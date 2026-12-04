import importlib
from types import SimpleNamespace
from unittest.mock import patch
from unittest import skipUnless

from django.apps import apps
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from recommendations.discovery_fields import discovery_fields
from recommendations.discovery_views import summarize
from recommendations.models import RecommendationAnime


@override_settings(AWS_S3_CUSTOM_DOMAIN='media.example.test')
class DiscoveryTests(APITestCase):
    url = '/api/discovery/'

    def work(self, identity=1, **changes):
        values = dict(title_zh=f'目录作品 {identity}', title_jp=f'Original {identity}', score=8,
                      season='2026-7', status_type='TV', tags='日常系,音乐', nsfw=False,
                      cover_url=f'https://media.example.test/covers/{identity}.jpg', synopsis='公开简介。' * 100)
        values.update(changes)
        # B2 fixtures explicitly carry source observations; never infer them in production.
        parts = values['season'].split('-')
        release = '-'.join(part.zfill(2) if index else part for index, part in enumerate(parts))
        values.update(source_release=release if release[:4].isdigit() else '', rating_count=1000,
                      collection_count=2000, discovery_regions='|日本|', discovery_metadata_version=1)
        return RecommendationAnime.objects.create(bangumi_id=identity, **values)

    def test_anonymous_and_expired_login_only_read_public_catalog(self):
        self.work()
        self.client.credentials(HTTP_AUTHORIZATION='Bearer expired-token')
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        self.assertEqual(response.data['results'][0]['title'], '目录作品 1')
        sql = '\n'.join(q['sql'].lower() for q in queries)
        for private in ('auth_user', 'anime_useranimerecord', 'recommendationpreference', 'count(', 'insert ', 'update ', 'synopsis'):
            self.assertNotIn(private, sql)
        self.assertLessEqual(len(queries), 3)

    def test_bounded_signed_forward_and_backward_pages(self):
        for i in range(1, 53):
            self.work(i)
        first = self.client.get(self.url).data
        self.assertEqual(len(first['results']), 24)
        self.assertIsNone(first['previous'])
        second = self.client.get(self.url, {'cursor': first['next']}).data
        third = self.client.get(self.url, {'cursor': second['next']}).data
        self.assertEqual([len(second['results']), len(third['results'])], [24, 4])
        self.assertIsNone(third['next'])
        all_ids = [r['bangumi_id'] for page in (first, second, third) for r in page['results']]
        self.assertEqual(all_ids, list(range(1, 53)))
        previous = self.client.get(self.url, {'cursor': third['previous']}).data
        self.assertEqual(previous['results'], second['results'])
        self.assertEqual(self.client.get(self.url, {'cursor': previous['previous']}).data['results'], first['results'])

    def test_search_id_names_and_exact_title_priority(self):
        self.work(1, title_zh='前缀动画后缀', score=10)
        self.work(2, title_zh='动画', score=1)
        self.work(3, title_zh='动画 后续', score=9)
        result = self.client.get(self.url, {'q': '动画', 'sort': 'score'}).data['results']
        self.assertEqual([r['bangumi_id'] for r in result], [2, 3, 1])
        self.assertEqual(len(self.client.get(self.url, {'q': 'Original 2'}).data['results']), 1)
        self.assertEqual(self.client.get(self.url, {'q': '3'}).data['results'][0]['bangumi_id'], 3)

    def test_filters_are_normalized_and_do_not_infer_from_titles(self):
        self.work(1, season='2026-07-01', status_type='Movie', tags='music,日常系')
        self.work(2, season='2026-1', tags='奇幻', title_zh='日常')
        self.work(3, season='2025-7', tags='日常')
        result = self.client.get(self.url, {'tag': '日常', 'year': '2026', 'quarter': '3', 'type': '剧场版'})
        self.assertEqual(result.status_code, 200)
        self.assertEqual([r['bangumi_id'] for r in result.data['results']], [1])
        self.assertEqual(self.client.get(self.url, {'tag': '日常', 'year': '2026'}).data['results'][0]['type'], '剧场版')

    def test_newest_oldest_and_unknown_dates(self):
        self.work(1, season='2026-1'); self.work(2, season='2026-7'); self.work(3, season='未知')
        self.assertEqual([r['bangumi_id'] for r in self.client.get(self.url, {'sort': 'newest', 'scope': 'all'}).data['results']], [2, 1, 3])
        self.assertEqual([r['bangumi_id'] for r in self.client.get(self.url, {'sort': 'oldest'}).data['results']], [1, 2])
        self.assertEqual(discovery_fields('2026-02-31', 'TV', '')['discovery_year'], 0)

    def test_all_ordinary_source_types_and_missing_details_are_readable(self):
        self.work(1, season='', status_type='Unknown', synopsis='', score=0, cover_url='')
        row = self.client.get(self.url+'1/').data['item']
        self.assertEqual((row['year'], row['score'], row['type'], row['synopsis'], row['cover']), (None, None, '', '', ''))
        self.assertEqual(row['source_url'], 'https://bgm.tv/subject/1')

    def test_unknown_and_adult_and_prohibited_identities_are_not_public(self):
        self.work(1, nsfw=True); self.work(2, nsfw=None)
        from recommendations.adult_policy import PROHIBITED_IDENTITIES
        if PROHIBITED_IDENTITIES:
            identity = next(iter(PROHIBITED_IDENTITIES)); self.work(identity)
            self.assertEqual(self.client.get(self.url+f'{identity}/').status_code, 404)
        self.assertEqual(self.client.get(self.url).data['results'], [])
        for identity in (1, 2, 999999):
            self.assertEqual(self.client.get(self.url+f'{identity}/').status_code, 404)

    def test_cursor_tampering_or_query_change_is_rejected(self):
        for i in range(1, 26): self.work(i)
        token = self.client.get(self.url).data['next']
        for params in ({'cursor': token+'x'}, {'cursor': token, 'tag': '音乐'}, {'cursor': 'x'*1025}):
            self.assertEqual(self.client.get(self.url, params).status_code, 400)

    def test_strict_query_contract_and_no_writes(self):
        for params in ({'user': 1}, {'page_size': 'all'}, {'q': 'x'*121}, {'q': '2147483648'}, {'q': '00'},
                       {'tag': 'unknown'}, {'year': '26'}, {'quarter': '5'}, {'type': 'all'}, {'sort': 'random'}, {'content_scope': 'include_adult'}):
            self.assertEqual(self.client.get(self.url, params).status_code, 400)
        self.assertEqual(self.client.get(self.url+'?tag=日常&tag=音乐').status_code, 400)
        for method in ('post', 'patch', 'delete'):
            self.assertEqual(getattr(self.client, method)(self.url).status_code, 405)

    def test_cover_only_uses_approved_host_and_exact_work_path(self):
        row = self.work(1, cover_url='https://bgm-img-proxy.example.test/covers/1.jpg')
        self.assertEqual(self.client.get(self.url+'1/').data['item']['cover'], '')
        row.cover_url = 'https://media.example.test/covers/2.jpg'; row.save()
        self.assertEqual(self.client.get(self.url+'1/').data['item']['cover'], '')
        row.cover_url = 'https://media.example.test/covers/1.jpg?v=1234567890abcdef'; row.save()
        self.assertEqual(self.client.get(self.url+'1/').data['item']['cover'], row.cover_url)

    def test_visibility_or_content_change_during_projection_is_rejected(self):
        self.work(1)
        def withdraw(anime):
            result = summarize(anime)
            RecommendationAnime.objects.filter(pk=anime.pk).update(nsfw=True)
            return result
        with patch('recommendations.discovery_views.summarize', side_effect=withdraw):
            self.assertEqual(self.client.get(self.url).status_code, 409)
        self.assertEqual(self.client.get(self.url+'1/').status_code, 404)

    def test_projection_follows_incremental_save_and_historical_backfill(self):
        row = self.work(1)
        row.season, row.tags = '2024-1', '奇幻'
        row.save(update_fields=['season', 'tags'])
        row.refresh_from_db()
        self.assertEqual((row.discovery_year, row.discovery_topics), (2024, '|奇幻|'))
        RecommendationAnime.objects.filter(pk=row.pk).update(discovery_year=0, discovery_topics='')
        module = importlib.import_module('recommendations.migrations.0024_recommendationanime_discovery_month_and_more')
        module.backfill(apps, SimpleNamespace(connection=connection))
        row.refresh_from_db()
        self.assertEqual((row.discovery_year, row.discovery_topics), (2024, '|奇幻|'))

    def test_private_endpoints_still_require_login(self):
        self.work(1)
        for path in ('/api/records/', '/api/recommendations/', '/api/recommendations/1/want/'):
            method = self.client.post if path.endswith('/want/') else self.client.get
            self.assertEqual(method(path).status_code, 401)
        self.assertFalse(get_user_model().objects.exists())

    def test_detail_synopsis_is_sql_bounded_and_not_marked_complete(self):
        self.work(1, synopsis='长' * 25000)
        with CaptureQueriesContext(connection) as queries:
            result = self.client.get(self.url+'1/').data['item']
        self.assertEqual(len(result['synopsis']), 20000)
        self.assertTrue(result['synopsis_truncated'])
        self.assertTrue(any('SUBSTR' in row['sql'].upper() for row in queries))

    def test_projection_maintenance_defaults_to_read_only(self):
        from django.core.management import call_command
        from io import StringIO
        row = self.work(1)
        RecommendationAnime.objects.filter(pk=row.pk).update(season='2024-1')
        call_command('rebuild_discovery_index', stdout=StringIO())
        row.refresh_from_db(); self.assertEqual(row.discovery_year, 2026)
        call_command('rebuild_discovery_index', apply=True, batch_size=1, stdout=StringIO())
        row.refresh_from_db(); self.assertEqual(row.discovery_year, 2024)

    @skipUnless(connection.vendor == 'postgresql', 'Requires isolated PostgreSQL query planner')
    def test_newest_query_uses_bounded_index_scan(self):
        from recommendations.discovery_views import public_catalog, LIST_FIELDS
        from anime.test_showcase_visibility import require_local_postgres
        require_local_postgres()
        RecommendationAnime.objects.bulk_create([
            RecommendationAnime(bangumi_id=1800000000+i, title_zh=f'索引探针 {i}', nsfw=False,
                season='2026-7', status_type='TV', tags='日常', **discovery_fields('2026-7', 'TV', '日常'))
            for i in range(2000)], batch_size=500)
        with connection.cursor() as cursor:
            cursor.execute('ANALYZE recommendations_recommendationanime')
        plan = public_catalog().only(*LIST_FIELDS).order_by('-discovery_year', '-discovery_month', 'bangumi_id')[:25].explain(analyze=True)
        self.assertIn('discovery_newest_idx', plan)
        self.assertIn('Limit', plan)
