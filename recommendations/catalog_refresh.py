"""Pinned public catalog refresh; reviewed recommendation features stay separate.

Plans carry per-field compare-and-swap hashes and source observation times.
Neither preparing nor applying a plan can create catalog/private records.
"""
from datetime import datetime
import hashlib
import json
from django.utils import timezone
from django.db import connection
from .discovery_metadata import FIELDS as METADATA, projections
from .discovery_fields import discovery_fields
from .features import feature_tags
from .normalization import clean_season
from .identity import normalized_title

TRACKED_FIELDS = ('title_zh', 'title_jp', 'score', 'rating_count', 'collection_count', 'source_rank',
    'tags', 'public_source_tags', 'season', 'status_type', 'synopsis', 'nsfw', *METADATA)
TRACKED_FIELDS = tuple(dict.fromkeys(TRACKED_FIELDS))


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), default=str).encode()).hexdigest()


def field_digest(field, value):
    return hashlib.md5(value.encode()).hexdigest() if field == 'synopsis' else digest(value)


def observed_after(row, fields, at):
    for field in fields:
        entry = row.get('source_observations', {}).get(field)
        # A receipt is valid only while the corresponding value is unchanged.
        current_hash = row.get('synopsis_hash') if field == 'synopsis' else field_digest(field, row.get(field))
        if entry and entry.get('hash') == current_hash:
            try:
                when = datetime.fromisoformat(entry['at'])
                if timezone.is_aware(when) and when > at:
                    return True
                continue
            except (ValueError, KeyError, TypeError):
                pass
        # Conservative bootstrap for records predating per-field provenance.
        if row['updated_at'] > at:
            return True
    return False


def changes_for(row, candidate, at, source):
    changes, pending = {}, {}
    def offer(field, value, group=None):
        if observed_after(row, group or [field], at):
            pending[field] = 'newer_or_unproven_observation'
            return
        old_hash = row.get('synopsis_hash') if field == 'synopsis' else digest(row.get(field))
        if old_hash != field_digest(field, value):
            changes[field] = {'before': old_hash, 'after': value}

    # Rating and sample size must come from the same observation.
    if candidate.get('rating_count') is not None:
        for field in ('score', 'rating_count', 'source_rank'):
            offer(field, candidate.get(field), ('score', 'rating_count', 'source_rank'))
    for field in ('collection_count', 'source_release', 'discovery_regions', 'discovery_excluded', 'discovery_metadata_version'):
        value = candidate.get(field)
        if value is not None and value != '':
            offer(field, value)
    for field in ('title_zh', 'title_jp', 'season', 'status_type'):
        value = candidate.get(field)
        if not value or value == row[field] or field == 'status_type' and value == '未知':
            continue
        equivalent = (normalized_title(value) == normalized_title(row[field]) if field.startswith('title')
                      else clean_season(value, {}) == clean_season(row[field], {}) if field == 'season' else False)
        if equivalent or not row[field]:
            offer(field, value)
        else:
            pending[field] = 'identity_review_required'
    if candidate.get('synopsis'):
        offer('synopsis', candidate['synopsis'])
    # A source downgrade may hide unsafe works immediately, but a broad refresh
    # cannot reverse a previously known adult classification.
    if candidate.get('nsfw') is True:
        offer('nsfw', candidate['nsfw'])
    elif row['nsfw'] is None and candidate.get('nsfw') is False:
        pending['nsfw'] = 'safety_review_required'
    raw = candidate.get('tags')
    if raw:
        offer('public_source_tags', raw)
        before = feature_tags(row['tags'], (row['title_zh'], row['title_jp']))
        after = feature_tags(raw, (candidate['title_zh'], candidate['title_jp']))
        if before and before == after:
            offer('tags', raw)
        elif raw != row['tags']:
            pending['tags'] = 'recommendation_features_review_required'
    review = {key: {'before': row.get(key), 'proposed': candidate.get(key)} for key, reason in pending.items()
              if reason in ('identity_review_required', 'recommendation_features_review_required')}
    return {'bangumi_id': row['bangumi_id'], 'changes': changes, 'pending': pending, 'review': review,
            'observed_at': at.isoformat(), 'source': source}


def apply_values(anime, entry):
    for field, change in entry['changes'].items():
        if field not in TRACKED_FIELDS or field_digest(field, getattr(anime, field)) != change['before']:
            raise ValueError('Catalog field changed since preview; stop and prepare a new plan.')
    observations = dict(anime.source_observations)
    for field, change in entry['changes'].items():
        setattr(anime, field, change['after'])
        observations[field] = {'at': entry['observed_at'], 'hash': field_digest(field, change['after']), 'source': entry['source']}
    anime.source_observations = observations
    values = discovery_fields(anime.season, anime.status_type,
        anime.public_source_tags if anime.public_source_tags is not None else anime.tags)
    values.update(projections(anime))
    for field, value in values.items():
        setattr(anime, field, value)
    return set(entry['changes']) | set(values) | {'source_observations'}


def publish_rows(groups):
    """One bounded PostgreSQL update instead of a CASE tree per field group.

    The caller holds row locks and has persisted its before-image backup.
    Only server-owned model field names/types enter the SQL; data is one bound
    JSON parameter. Missing keys preserve the corresponding current value.
    """
    if connection.vendor != 'postgresql':
        from .models import RecommendationAnime
        for fields, rows in groups.items():
            RecommendationAnime.objects.bulk_update(rows, fields)
        return
    from .models import RecommendationAnime
    allowed = set(TRACKED_FIELDS) | {'discovery_year', 'discovery_month', 'discovery_type', 'discovery_topics',
        'discovery_release_start', 'discovery_release_end', 'discovery_merit', 'discovery_release_key', 'source_observations'}
    payload, fields = [], set()
    for selected, rows in groups.items():
        if not set(selected) <= allowed:
            raise ValueError('Unexpected catalog write field.')
        fields.update(selected)
        payload.extend({'bangumi_id': row.bangumi_id, **{key: getattr(row, key) for key in selected}} for row in rows)
    if not payload:
        return
    quote = connection.ops.quote_name
    assignments = []
    for key in sorted(fields):
        column = quote(key)
        expression = f"entry.data -> '{key}'" if key == 'source_observations' else f"(entry.data ->> '{key}')::{RecommendationAnime._meta.get_field(key).db_type(connection)}"
        assignments.append(f"{column} = CASE WHEN entry.data ? '{key}' THEN {expression} ELSE catalog.{column} END")
    with connection.cursor() as cursor:
        cursor.execute(f"UPDATE {quote(RecommendationAnime._meta.db_table)} AS catalog SET {', '.join(assignments)} "
            "FROM jsonb_array_elements(%s::jsonb) AS entry(data) WHERE catalog.bangumi_id = (entry.data ->> 'bangumi_id')::integer",
            [json.dumps(payload, ensure_ascii=False, default=str)])
        if cursor.rowcount != len(payload):
            raise ValueError('Catalog publication row count changed.')
