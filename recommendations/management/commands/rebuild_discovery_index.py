from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from recommendations.discovery_fields import discovery_fields, FIELDS
from recommendations.models import RecommendationAnime
from recommendations.discovery_metadata import projections, PROJECTION_FIELDS


class Command(BaseCommand):
    help = 'Rebuild only public discovery projections after out-of-band catalog writes. Dry run unless --apply.'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--batch-size', type=int, default=500)

    def handle(self, *args, **options):
        size = options['batch_size']
        if not 1 <= size <= 1000:
            raise CommandError('batch-size must be between 1 and 1000')
        last = scanned = changed = 0
        while True:
            with transaction.atomic():
                query = RecommendationAnime.objects.filter(pk__gt=last).order_by('pk').only('pk', 'season', 'status_type', 'tags', 'public_source_tags', 'score', 'rating_count', 'source_release', *FIELDS, *PROJECTION_FIELDS)
                if options['apply']:
                    query = query.select_for_update()
                rows = list(query[:size])
                pending = []
                for row in rows:
                    values = discovery_fields(row.season, row.status_type, row.public_source_tags if row.public_source_tags is not None else row.tags)
                    values.update(projections(row))
                    if any(getattr(row, key) != value for key, value in values.items()):
                        for key, value in values.items():
                            setattr(row, key, value)
                        pending.append(row)
                if options['apply'] and pending:
                    RecommendationAnime.objects.bulk_update(pending, (*FIELDS, *PROJECTION_FIELDS), batch_size=size)
                scanned += len(rows); changed += len(pending)
                if rows:
                    last = rows[-1].pk
            if len(rows) < size:
                break
        self.stdout.write(f'{"Applied" if options["apply"] else "Dry run"}: scanned={scanned}, changed={changed}; source/private data untouched.')
