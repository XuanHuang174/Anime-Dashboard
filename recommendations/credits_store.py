"""Atomic public-only publication. Input is local ArchivePlan, never HTTP JSON."""
from datetime import datetime
import json
from django.db import transaction, connection

from .credits_aliases import ALIAS_VERSION
from .credits_contract import MAPPING_VERSION, normalize_alias
from .credits_models import (CreditsState, CreditsSnapshot, CreditsSubject, CreditsPerson, CreditsCharacter,
    CreditsAlias, CreditsObservation, CreditsHead, CreditsAssertion)
from .credits_source import digest, MAX_BATCH, MAX_ROOT_ROWS
from .source_pipeline import SourceError


class CreditsConflict(SourceError):
    pass


def _existing_entities(model, snapshot, rows, identity_key):
    if not rows:
        return {}
    if connection.vendor != 'postgresql':
        return {getattr(row, identity_key): row for row in model.objects.filter(snapshot=snapshot,
            **{identity_key + '__in': [row[identity_key] for row in rows]})}
    # Compare full public entity values inside PostgreSQL. Only IDs and an
    # equality result cross the wire; no weakened source-revision-only check.
    values = {row[identity_key]: {k: v for k, v in row.items() if k != 'names'} for row in rows}
    fields = sorted(next(iter(values.values())))
    if any(set(value) != set(fields) for value in values.values()):
        raise CreditsConflict('同批实体字段集合不同。')
    quote = connection.ops.quote_name
    pairs = ','.join(f"'{key}',entity.{quote(model._meta.get_field(key).column)}" for key in fields)
    payload = [{'identity': identity, 'values': value} for identity, value in values.items()]
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT entity.id, entity.{quote(identity_key)}, jsonb_build_object({pairs}) = expected.data->'values' "
            f"FROM {quote(model._meta.db_table)} entity JOIN jsonb_array_elements(%s::jsonb) expected(data) "
            f"ON entity.{quote(identity_key)}=(expected.data->>'identity')::integer WHERE entity.snapshot_id=%s",
            [json.dumps(payload,ensure_ascii=False),snapshot.pk])
        existing = {}
        for pk, identity, matches in cursor.fetchall():
            if not matches:
                raise CreditsConflict('同一快照的实体内容不同，拒绝覆盖。')
            row = model(pk=pk, snapshot=snapshot, **values[identity])
            row._state.adding = False; row._state.db = snapshot._state.db
            existing[identity] = row
    return existing


def _validate_aliases(expected):
    if not expected:
        return
    # C collation matches the source contract's Unicode code-point ordering.
    # Compare the entire ordered set rather than returning every public name.
    payload = [{'person': key, 'aliases': sorted(value)} for key, value in expected.items()]
    with connection.cursor() as cursor:
        cursor.execute("SELECT expected.data->>'person' FROM jsonb_array_elements(%s::jsonb) expected(data) "
            "LEFT JOIN recommendations_creditsalias alias ON alias.person_id=(expected.data->>'person')::bigint "
            "GROUP BY expected.data HAVING COALESCE(jsonb_agg(jsonb_build_array(alias.name,alias.search_key) "
            'ORDER BY alias.name COLLATE "C",alias.search_key COLLATE "C") FILTER (WHERE alias.id IS NOT NULL),'
            "'[]'::jsonb) IS DISTINCT FROM expected.data->'aliases' LIMIT 1",[json.dumps(payload,ensure_ascii=False)])
        if cursor.fetchone():
            raise CreditsConflict('同一快照别名内容不同，拒绝覆盖。')


def _entities(model, snapshot, rows, identity_key):
    existing = _existing_entities(model, snapshot, rows, identity_key)
    pending = []
    for data in rows:
        identity = data[identity_key]
        values = {key: value for key, value in data.items() if key != 'names'}
        if identity in existing:
            if any(getattr(existing[identity], key) != value for key, value in values.items()):
                raise CreditsConflict('同一快照的实体内容不同，拒绝覆盖。')
        else:
            pending.append(model(snapshot=snapshot, **values))
    model.objects.bulk_create(pending, batch_size=500)
    existing.update({getattr(row, identity_key): row for row in pending})
    return existing, pending


@transaction.atomic
def publish_batch(prepared, *, historical_baseline=False):
    body = {key: value for key, value in prepared.items() if key != 'fingerprint'}
    if digest(body) != prepared.get('fingerprint'):
        raise CreditsConflict('参与关系预检内容已变化。')
    snapshot = prepared['snapshot']
    if snapshot['mapping_version'] != MAPPING_VERSION or snapshot['alias_version'] != ALIAS_VERSION:
        raise CreditsConflict('参与关系映射或别名解析版本不兼容。')
    observations = prepared['observations']
    roots = {row['bangumi_id'] for row in observations}
    if (not 1 <= len(roots) <= MAX_BATCH or len(observations) != 2 * len(roots)
            or len({(row['bangumi_id'], row['kind']) for row in observations}) != len(observations)
            or any(row['kind'] not in ('studio', 'voice_actor') or len(row['facts']) > MAX_ROOT_ROWS for row in observations)):
        raise SourceError('发布批次超限或观察种类不完整。')
    CreditsState.objects.get_or_create(pk=1)
    state = CreditsState.objects.select_for_update().get(pk=1)
    known = CreditsSnapshot.objects.filter(snapshot_version=snapshot['snapshot_version'],
        mapping_version=MAPPING_VERSION, alias_version=ALIAS_VERSION).first()
    if known and (known.pk != snapshot['id'] or any(getattr(known, key) != value
            for key, value in snapshot.items() if key not in ('id', 'source_at'))
            or known.source_at != datetime.fromisoformat(snapshot['source_at'])):
        raise CreditsConflict('同版本归档来源不同，拒绝替换快照。')
    heads = {(row.bangumi_id, row.kind): row for row in CreditsHead.objects.filter(bangumi_id__in=roots)
             .select_related('last_attempt__snapshot').only('id','bangumi_id','kind','current_id','last_attempt_id',
                'last_attempt__snapshot__source_at')}
    existing = {(row.bangumi_id, row.kind): row for row in CreditsObservation.objects.filter(snapshot_id=snapshot['id'], bangumi_id__in=roots)}
    pending = []
    for row in observations:
        key = row['bangumi_id'], row['kind']
        if key in existing:
            old = existing[key]
            if old.fingerprint != row['fingerprint'] or old.coverage != row['coverage'] or old.diagnostics != row['diagnostics']:
                raise CreditsConflict('同一快照观察内容不同，拒绝覆盖历史。')
            continue
        head = heads.get(key)
        if head and head.last_attempt and head.last_attempt.snapshot.source_at > datetime.fromisoformat(snapshot['source_at']):
            raise CreditsConflict('不能用旧归档回退此作品的参与关系。')
        pending.append(row)
    if not pending:
        return {'changed': False, 'revision': state.revision, 'published': 0, 'quarantined': 0, 'replayed': len(existing)}
    if known is None:
        known = CreditsSnapshot.objects.create(**{**snapshot, 'source_at': datetime.fromisoformat(snapshot['source_at'])})
    _entities(CreditsSubject, known, prepared['subjects'], 'bangumi_id')
    people, new_people = _entities(CreditsPerson, known, prepared['persons'], 'person_id')
    characters, _ = _entities(CreditsCharacter, known, prepared['characters'], 'character_id')
    alias_rows = []
    current_aliases = {}
    new_ids = {person.pk for person in new_people}
    old_ids = [person.pk for person in people.values() if person.pk not in new_ids]
    if connection.vendor != 'postgresql':
        for person_id, name, key in CreditsAlias.objects.filter(person_id__in=old_ids).values_list('person_id', 'name', 'search_key'):
            current_aliases.setdefault(person_id, set()).add((name, key))
    expected_aliases = {}
    for data in prepared['persons']:
        person = people[data['person_id']]
        aliases = {(name, normalize_alias(person.person_id, name)['search_key']) for name in data['names']}
        if person.pk in new_ids:
            alias_rows.extend(CreditsAlias(person=person, name=name, search_key=key) for name, key in sorted(aliases))
        elif connection.vendor == 'postgresql':
            expected_aliases[person.pk] = aliases
        elif aliases != current_aliases.get(person.pk, set()):
            raise CreditsConflict('同一快照别名内容不同，拒绝覆盖。')
    if connection.vendor == 'postgresql':
        _validate_aliases(expected_aliases)
    CreditsAlias.objects.bulk_create(alias_rows, batch_size=500)
    new_observations = [CreditsObservation(snapshot=known, **{key: value for key, value in row.items() if key != 'facts'}) for row in pending]
    CreditsObservation.objects.bulk_create(new_observations, batch_size=100)
    assertion_rows = []
    published = 0
    for data, observation in zip(pending, new_observations):
        for fact in data['facts']:
            assertion_rows.append(CreditsAssertion(observation=observation,
                person=people.get(fact['person_id']), character=characters.get(fact.get('character_id')),
                source_person_id=fact['person_id'], source_character_id=fact.get('character_id', 0),
                source_code=fact.get('source_position', fact.get('source_cast_type')),
                role_type=fact.get('role_type'), source_order=fact.get('source_order'),
                source_note=fact.get('source_episode_note', fact.get('source_note', '')),
                source_eligible=fact['source_eligible'], review_reasons=fact['review_reasons'],
                annotation_warnings=fact.get('annotation_warnings', [])))
        key = data['bangumi_id'], data['kind']
        head = heads.get(key) or CreditsHead(bangumi_id=key[0], kind=key[1])
        head.last_attempt = observation
        if data['coverage'] in ('observed', 'empty_observed'):
            head.current = observation; published += 1
        heads[key] = head
    CreditsAssertion.objects.bulk_create(assertion_rows, batch_size=500)
    affected = [heads[row['bangumi_id'], row['kind']] for row in pending]
    CreditsHead.objects.bulk_create([head for head in affected if head.pk is None], batch_size=100)
    CreditsHead.objects.bulk_update([head for head in affected if head.pk is not None], ('last_attempt', 'current'), batch_size=100)
    from .creator_activity import publish
    if historical_baseline:
        publish(new_observations, baseline=True)
    else:
        publish(new_observations)
    state.revision += 1; state.save(update_fields=('revision',))
    return {'changed': True, 'revision': state.revision, 'published': published,
            'quarantined': len(pending) - published, 'replayed': len(existing)}
