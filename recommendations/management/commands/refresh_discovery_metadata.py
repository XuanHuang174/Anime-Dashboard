"""Offline metadata backfill. Never creates catalog rows or touches journals."""
from collections import Counter
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from recommendations.discovery_metadata import FIELDS, PROJECTION_FIELDS, source_metadata, projections, release_bounds
from recommendations.models import RecommendationAnime
from recommendations.source_pipeline import subject_rows, SourceError
from recommendations.normalization import clean_id


class Command(BaseCommand):
    help = 'Audit/backfill discovery metadata from a pinned official archive; dry run unless --apply.'

    def add_arguments(self, parser):
        parser.add_argument('--archive', required=True)
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--batch-size', type=int, default=500)

    def handle(self, *args, **options):
        size = options['batch_size']
        if not 1 <= size <= 1000:
            raise CommandError('batch-size must be between 1 and 1000')
        stats, batch = Counter(), {}
        today = timezone.localdate()

        def flush():
            with transaction.atomic():
                query = RecommendationAnime.objects.filter(bangumi_id__in=batch).order_by('pk').only('pk', 'bangumi_id', 'score', *FIELDS, *PROJECTION_FIELDS)
                if options['apply']:
                    query = query.select_for_update()
                rows = list(query)
                pending = []
                for row in rows:
                    stats['matched'] += 1
                    values = batch[row.bangumi_id]
                    changed = any(getattr(row, key) != value for key, value in values.items())
                    for key, value in values.items():
                        setattr(row, key, value)
                    derived = projections(row)
                    changed |= any(getattr(row, key) != value for key, value in derived.items())
                    for key, value in derived.items():
                        setattr(row, key, value)
                    if changed:
                        pending.append(row)
                stats['changed'] += len(pending)
                if options['apply'] and pending:
                    RecommendationAnime.objects.bulk_update(pending, (*FIELDS, *PROJECTION_FIELDS), batch_size=size)
            batch.clear()

        try:
            with subject_rows(options['archive']) as rows:
                for _, raw in rows:
                    if not isinstance(raw, dict) or raw.get('type') != 2:
                        continue
                    try:
                        identity = clean_id(raw.get('id'))
                    except ValueError:
                        stats['invalid_id'] += 1
                        continue
                    values = source_metadata(raw)
                    stats['archive_animation'] += 1
                    _, end = release_bounds(values['source_release'])
                    if (raw.get('nsfw') is False and raw.get('platform') in (1, 2, 3, 5)
                            and '|日本|' in values['discovery_regions'] and not values['discovery_excluded']
                            and end and end <= today):
                        for threshold in (100, 200, 500):
                            if (values['rating_count'] or 0) >= threshold:
                                stats[f'archive_curated_votes_ge_{threshold}'] += 1
                    batch[identity] = values
                    if len(batch) >= size:
                        flush()
                if batch:
                    flush()
        except (OSError, SourceError, ValueError) as exc:
            raise CommandError(str(exc)) from None
        self.stdout.write(('Applied' if options['apply'] else 'Dry run') + ': ' + ', '.join(f'{key}={value}' for key, value in sorted(stats.items())))
