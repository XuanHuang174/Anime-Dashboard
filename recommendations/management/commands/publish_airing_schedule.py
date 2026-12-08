"""Read-only preflight by default, explicit pinned compare-and-swap publication."""
import json
import time
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from recommendations.airing_schedule import build_schedule, CATALOG_FIELDS, schedule_changes
from recommendations.airing_models import AiringState, AiringSnapshot
from recommendations.catalog_refresh import digest
from recommendations.models import RecommendationAnime
from recommendations.quality_readonly import readonly_snapshot
from recommendations.source_pipeline import artifact_writer
from .refresh_catalog_archive import target_id

CATALOG_BATCH_SIZE = 500
MAX_CATALOG_ROWS = 100000


def read_json(path):
    if path.stat().st_size > 64*1024**2:
        raise ValueError('Input artifact exceeds bound')
    return json.loads(path.read_text(encoding='utf-8'))


def catalog_rows(*, lock=False, deadline=None):
    # Bound each network result while retaining the caller's single snapshot /
    # publication transaction. PK keysets also retain rows without a Bangumi ID;
    # every batch acquires the same row locks when publishing. The final digest
    # still covers the complete catalog, never just the matching season.
    rows, last_pk = [], None
    while True:
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError('Catalog phase budget exhausted')
        query = RecommendationAnime.objects.order_by('pk')
        if last_pk is not None:
            query = query.filter(pk__gt=last_pk)
        if lock:
            query = query.select_for_update()
        batch = list(query.values('pk', *CATALOG_FIELDS)[:CATALOG_BATCH_SIZE])
        if not batch:
            break
        last_pk = batch[-1]['pk']
        rows.extend({key: row[key] for key in CATALOG_FIELDS} for row in batch)
        if len(rows) > MAX_CATALOG_ROWS:
            raise ValueError('Catalog exceeds F1 capacity')
    return sorted(rows, key=lambda row: row['bangumi_id'] or 0)


class Command(BaseCommand):
    help = 'F1 source coverage/preflight; publishes only explicit approved source snapshot plans, never user data.'

    def add_arguments(self, parser):
        parser.add_argument('--source', type=Path, required=True)
        parser.add_argument('--channels', type=Path, default=Path(__file__).resolve().parents[2]/'data'/'airing_tv_channels.json')
        parser.add_argument('--reviews', type=Path)
        parser.add_argument('--catalog-file', type=Path, help='Pinned public API catalog; report only, no database connection')
        parser.add_argument('--year', type=int, required=True)
        parser.add_argument('--quarter', type=int, choices=(1,4,7,10), required=True)
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--report', type=Path, help='Read-only, works before new migration is applied')
        mode.add_argument('--plan', type=Path)
        mode.add_argument('--apply-plan', type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--receipt', type=Path)

    def handle(self, *args, **opts):
        from recommendations.airing_schedule import publish_schedule
        from recommendations.season_calendar import source_state
        from django.utils import timezone
        try:
            bundle = read_json(opts['source'])
            channels = read_json(opts['channels'])
            reviews = read_json(opts['reviews']) if opts['reviews'] else []
            if opts['catalog_file']:
                if not opts['report']:
                    raise ValueError('Offline public catalog may only generate reports, not database publication plans')
                captured = read_json(opts['catalog_file'])
                if (captured.get('version')!='public-airing-catalog.f1.v1' or captured.get('id')!=digest({k:v for k,v in captured.items() if k!='id'})
                    or (captured.get('year'),captured.get('quarter'))!=(opts['year'],opts['quarter'])):
                    raise ValueError('Public API catalog checksum/quarter mismatch')
                rows,weekdays,expected_revision = captured['rows'],captured['weekdays'],0
            else:
                with readonly_snapshot(timeout_ms=120000):
                    rows = catalog_rows()
                    weekdays = source_state(timezone.now())['entries']
                    expected_revision = 0 if opts['report'] else (AiringState.objects.filter(pk=1).values_list('revision',flat=True).first() or 0)
            schedule = build_schedule(bundle, rows, channels, overrides=reviews, weekdays=weekdays,
                                      year=opts['year'], quarter=opts['quarter'])
            if opts['report']:
                with artifact_writer(opts['report']) as out:
                    json.dump(schedule,out,ensure_ascii=False,indent=2)
                self.stdout.write(json.dumps({'snapshot':schedule['id'], **{k:v for k,v in schedule['report'].items() if k in ('cohort_size','coverage','canonical_episodes','mapped_titles')}})); return
            # Replays use the original expected version, but require all original
            # source, catalog, channel policy and reviewed evidence to match.
            old = read_json(opts['apply_plan']) if opts['apply_plan'] else None
            with readonly_snapshot():
                prior_id = old['previous'] if old else AiringState.objects.filter(pk=1).values_list('current_id',flat=True).first()
                prior = AiringSnapshot.objects.filter(pk=prior_id).first() if prior_id else None
            changes = schedule_changes(prior.body if prior else None, schedule)
            if changes['identity_conflicts']:
                raise ValueError('Source PID changed episode/work identity; review before publishing')
            plan = {'target':target_id(),'expected_revision':old['expected_revision'] if old else expected_revision,
                    'previous':prior_id,'changes':changes,'schedule':schedule}
            plan['fingerprint'] = digest(plan)
            if opts['plan']:
                with artifact_writer(opts['plan']) as out:
                    json.dump(plan,out,ensure_ascii=False)
                self.stdout.write(json.dumps({'plan':plan['fingerprint'],'coverage':schedule['report']['coverage']})); return
            if (not opts['receipt'] or opts['receipt'].exists() or opts['expected_plan']!=plan['fingerprint'] or old!=plan):
                raise ValueError('A matching pinned plan, target and new receipt path are required')
            # Reserve the receipt before committing; an unwritable path must not
            # be discovered only after the DB publication.
            with artifact_writer(opts['receipt']) as out:
                result = publish_schedule(schedule, expected_revision=plan['expected_revision'], catalog_rows=lambda:catalog_rows(lock=True))
                json.dump(result,out)
            self.stdout.write(json.dumps(result))
        except (ValueError,TypeError,KeyError,OSError,DatabaseError) as exc:
            message = type(exc).__name__ if isinstance(exc,DatabaseError) else str(exc)
            raise CommandError('F1 stopped: '+message) from None
