from unittest.mock import patch

from django.db import connection, transaction
from django.test import TransactionTestCase
from django.test.utils import CaptureQueriesContext

from recommendations.airing_schedule import CATALOG_FIELDS, catalog_digest
from recommendations.management.commands.publish_airing_schedule import catalog_rows
from recommendations.models import RecommendationAnime
from recommendations.quality_readonly import readonly_snapshot


class PublicationTransportTests(TransactionTestCase):
    def setUp(self):
        RecommendationAnime.objects.bulk_create([
            RecommendationAnime(bangumi_id=10000-i, title_zh=f'分段目录 {i}') for i in range(531)
        ] + [RecommendationAnime(title_zh='未核对身份一'), RecommendationAnime(title_zh='未核对身份二')])

    def test_complete_digest_including_null_id_rows_uses_bounded_keysets(self):
        expected = list(RecommendationAnime.objects.order_by('bangumi_id', 'pk').values(*CATALOG_FIELDS))
        with readonly_snapshot():
            with CaptureQueriesContext(connection) as queries:
                actual = catalog_rows()
        self.assertEqual(len(actual), 533)
        self.assertEqual(catalog_digest(actual), catalog_digest(expected))
        self.assertEqual({r['title_zh'] for r in actual if r['bangumi_id'] is None}, {'未核对身份一', '未核对身份二'})
        self.assertEqual(len(queries), 3)
        self.assertTrue(all('LIMIT 500' in q['sql'] and 'OFFSET' not in q['sql'] for q in queries))

    def test_every_publication_batch_retains_row_locks(self):
        if connection.vendor != 'postgresql':
            self.skipTest('PostgreSQL row locks')
        with transaction.atomic():
            with CaptureQueriesContext(connection) as queries:
                rows = catalog_rows(lock=True)
        self.assertEqual(len(rows), 533)
        self.assertEqual(len(queries), 3)
        self.assertTrue(all('FOR UPDATE' in q['sql'] for q in queries))

    def test_capacity_cannot_silently_truncate_last_batch(self):
        with patch('recommendations.management.commands.publish_airing_schedule.MAX_CATALOG_ROWS', 532):
            with readonly_snapshot():
                with self.assertRaisesRegex(ValueError, 'capacity'):
                    catalog_rows()
