"""Prepare a pinned diff, then publish exactly that reviewed diff in batches."""
from collections import Counter, defaultdict
from datetime import datetime, timezone as utc
import hashlib
import json
import os
from pathlib import Path
import re

from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction, DatabaseError
from django.db.models.functions import MD5

from recommendations.catalog_refresh import TRACKED_FIELDS, apply_values, changes_for, digest, field_digest, observed_after, publish_rows
from recommendations.models import RecommendationAnime
from recommendations.source_pipeline import subject_rows, normalize_subject, SourceError, artifact_writer
from recommendations.quality_readonly import readonly_snapshot


def target_id():
    config = connection.settings_dict
    return digest([config['ENGINE'], config.get('HOST', ''), str(config['NAME'])])


def verify_archive(path, expected):
    match = re.fullmatch(r'dump-(\d{4}-\d{2}-\d{2}\.\d{6})Z\.zip', path.name)
    if not match or not re.fullmatch('[a-f0-9]{64}', expected or ''):
        raise ValueError('A dated archive and its pinned SHA256 are required.')
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
            raise ValueError('Archive checksum mismatch.')
    return datetime.strptime(match[1], '%Y-%m-%d.%H%M%S').replace(tzinfo=utc.utc)


class Command(BaseCommand):
    help = 'Pinned catalog diff; --apply-plan + --expected-plan publishes existing rows only. Never downloads or writes journals.'

    def add_arguments(self, parser):
        parser.add_argument('--archive', type=Path, required=True)
        parser.add_argument('--sha256', required=True)
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--plan', type=Path)
        mode.add_argument('--apply-plan', type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--receipt', type=Path)
        parser.add_argument('--backup', type=Path)
        parser.add_argument('--batch-size', type=int, default=100)
        parser.add_argument('--catalog-snapshot', type=Path, help='Optional operator-owned preflight snapshot; apply still compares every changed field under lock.')
        parser.add_argument('--snapshot-sha256')

    def handle(self, *args, **options):
        try:
            if not 1 <= options['batch_size'] <= 500:
                raise ValueError('Batch size must be 1–500.')
            at = verify_archive(options['archive'], options['sha256'])
            if options['plan']:
                return self.preview(options, at)
            return self.publish(options, at)
        except (ValueError, OSError, SourceError, DatabaseError) as exc:
            detail = type(exc).__name__ if isinstance(exc, DatabaseError) else str(exc)
            raise CommandError(f'Catalog refresh stopped: {detail}. Committed batches remain resumable.') from None

    def preview(self, options, at):
        if options['plan'].exists():
            raise ValueError('Use a new plan path.')
        catalog, last = {}, 0
        if options['catalog_snapshot']:
            path = options['catalog_snapshot']
            with path.open('rb') as source:
                if hashlib.file_digest(source, 'sha256').hexdigest() != options['snapshot_sha256']:
                    raise ValueError('Preflight snapshot changed.')
            for line in path.read_text(encoding='utf-8').splitlines():
                row = json.loads(line)
                row['updated_at'] = datetime.fromisoformat(row['updated_at'])
                row.setdefault('source_observations', {})
                row.setdefault('public_source_tags', None)
                row['synopsis_hash'] = row.get('synopsis_hash', row.get('synopsis_checksum'))
                catalog[row['bangumi_id']] = row
        while not options['catalog_snapshot']:
            with readonly_snapshot(timeout_ms=120000):
                rows = list(RecommendationAnime.objects.filter(pk__gt=last).order_by('pk')
                    .annotate(synopsis_hash=MD5('synopsis')).values('pk', 'bangumi_id', 'updated_at',
                        'source_observations', 'synopsis_hash', *[f for f in TRACKED_FIELDS if f != 'synopsis'])[:500])
            if not rows:
                break
            catalog.update({r['bangumi_id']: r for r in rows}); last = rows[-1]['pk']
            self.stdout.write(f'Read public rows: {len(catalog)}'); self.stdout.flush()
        entries, counts, pending = [], Counter(), Counter()
        with subject_rows(options['archive']) as source:
            seen = set()
            for _, raw in source:
                if not isinstance(raw, dict) or raw.get('type') != 2:
                    continue
                if raw.get('id') in seen:
                    raise ValueError('Duplicate archive subject.')
                seen.add(raw.get('id'))
                row = catalog.get(raw.get('id'))
                if not row:
                    counts['new_rows_pending_review'] += 1
                    continue
                candidate = normalize_subject(raw)
                # Same text cleaning used by normal catalog imports.
                from django.utils.html import strip_tags
                import html
                if candidate.get('synopsis'):
                    candidate['synopsis'] = html.unescape(strip_tags(candidate['synopsis']))
                entry = changes_for(row, candidate, at, options['sha256'])
                # A compact preflight snapshot may omit a nonchanging field;
                # never invent its previous value for compare-and-swap.
                entry['changes'] = {k: v for k, v in entry['changes'].items() if k in row or k == 'synopsis'}
                if entry['changes'] or entry['pending']:
                    entries.append(entry)
                counts.update(entry['changes'].keys())
                pending.update(entry['pending'].values())
        body = {'version': 'catalog.refresh.v1', 'target': target_id(), 'archive_sha256': options['sha256'],
                'source_at': at.isoformat(), 'catalog_count': len(catalog), 'entries': entries,
                'snapshot_sha256': options.get('snapshot_sha256'),
                'changed_fields': dict(counts), 'pending_reasons': dict(pending)}
        plan = {**body, 'fingerprint': digest(body)}
        with artifact_writer(options['plan']) as output:
            json.dump(plan, output, ensure_ascii=False)
        self.stdout.write(json.dumps({key: plan[key] for key in ('fingerprint', 'catalog_count', 'changed_fields', 'pending_reasons')}))

    def publish(self, options, at):
        if not all(options.get(k) for k in ('expected_plan', 'receipt', 'backup')):
            raise ValueError('Apply requires the preview fingerprint, receipt and backup paths.')
        if options['receipt'].exists() or options['backup'].exists():
            raise ValueError('Use new receipt and backup paths, including for a resumed run.')
        if options['apply_plan'].stat().st_size > 256 * 1024 ** 2:
            raise ValueError('Plan is too large.')
        plan = json.loads(options['apply_plan'].read_text(encoding='utf-8'))
        body = {k: v for k, v in plan.items() if k != 'fingerprint'}
        if (digest(body) != options['expected_plan'] or plan.get('fingerprint') != options['expected_plan']
                or plan.get('version') != 'catalog.refresh.v1' or plan.get('target') != target_id()
                or plan.get('archive_sha256') != options['sha256'] or plan.get('source_at') != at.isoformat()):
            raise ValueError('Plan, database, observation date or archive changed.')
        entries = [entry for entry in plan['entries'] if entry['changes']]
        if len({e['bangumi_id'] for e in entries}) != len(entries):
            raise ValueError('Duplicate plan identities.')
        options['backup'].parent.mkdir(parents=True, exist_ok=True)
        receipt = {'plan': plan['fingerprint'], 'target': target_id(), 'batches': [], 'complete': False}
        with options['backup'].open('x', encoding='utf-8') as backup:
            try:
                for offset in range(0, len(entries), options['batch_size']):
                    selected = entries[offset:offset + options['batch_size']]
                    needed = {'pk', 'bangumi_id', 'updated_at', 'source_observations', 'season', 'status_type',
                              'tags', 'public_source_tags', 'score', 'rating_count', 'source_rank', 'source_release',
                              'discovery_year', 'discovery_month', 'discovery_type', 'discovery_topics',
                              'discovery_release_start', 'discovery_release_end', 'discovery_merit', 'discovery_release_key'}
                    needed.update(key for e in selected for key in e['changes'] if key != 'synopsis')
                    with transaction.atomic():
                        rows = {a.bangumi_id: a for a in RecommendationAnime.objects.select_for_update()
                                .filter(bangumi_id__in=[e['bangumi_id'] for e in selected])
                                .only(*needed).annotate(_synopsis_hash=MD5('synopsis'))}
                        if len(rows) != len(selected):
                            raise ValueError('Catalog identity disappeared.')
                        synopsis_ids = [e['bangumi_id'] for e in selected if 'synopsis' in e['changes']]
                        for identity, synopsis in RecommendationAnime.objects.filter(bangumi_id__in=synopsis_ids).values_list('bangumi_id', 'synopsis'):
                            rows[identity].synopsis = synopsis
                        changed, replayed = 0, 0
                        groups = defaultdict(list)
                        for entry in selected:
                            anime = rows[entry['bangumi_id']]
                            if entry['observed_at'] != at.isoformat() or entry['source'] != options['sha256']:
                                raise ValueError('Entry source differs from envelope.')
                            if all(getattr(anime, key) == value['after'] and anime.source_observations.get(key, {}).get('source') == entry['source']
                                   for key, value in entry['changes'].items()):
                                replayed += 1; continue
                            current = {key: getattr(anime, key) for key in needed}
                            current.update(updated_at=anime.updated_at, source_observations=anime.source_observations,
                                           synopsis_hash=anime._synopsis_hash)
                            checking = set(entry['changes'])
                            if checking & {'score', 'rating_count', 'source_rank'}:
                                checking.update(('score', 'rating_count', 'source_rank'))
                            if observed_after(current, checking, at):
                                raise ValueError('A newer source observation arrived after preview.')
                            before = {key: getattr(anime, key) for key in entry['changes']}
                            before.update(bangumi_id=anime.bangumi_id, source_observations=anime.source_observations)
                            backup.write(json.dumps(before, ensure_ascii=False)+'\n')
                            fields = apply_values(anime, entry)
                            groups[tuple(sorted(fields))].append(anime)
                            changed += 1
                        backup.flush(); os.fsync(backup.fileno())
                        publish_rows(groups)
                    receipt['batches'].append({'offset': offset, 'changed': changed, 'replayed': replayed})
                    self.stdout.write(json.dumps(receipt['batches'][-1])); self.stdout.flush()
                receipt['complete'] = True
            finally:
                with artifact_writer(options['receipt']) as output:
                    json.dump(receipt, output, ensure_ascii=False, indent=2)
