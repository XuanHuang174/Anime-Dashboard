import io
import json
import tempfile
from datetime import date
from pathlib import Path
from unittest.mock import patch
from unittest import skipUnless

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase
from anime.models import Anime, UserAnimeRecord
from recommendations.discovery_metadata import source_metadata, release_bounds, projections
from recommendations.ingestion import normalize_row, upsert_anime
from recommendations.models import RecommendationAnime
from recommendations.binding import bind_record


@override_settings(AWS_S3_CUSTOM_DOMAIN='media.example.test')
class DiscoveryB2Tests(APITestCase):
    url = '/api/discovery/'

    def setUp(self):
        clock = patch('django.utils.timezone.localdate', return_value=date(2026, 12, 4))
        clock.start(); self.addCleanup(clock.stop)
        self.user = get_user_model().objects.create_user(username='b2-owner')
        self.other = get_user_model().objects.create_user(username='b2-other')

    def work(self, identity, **changes):
        values = dict(title_zh=f'作品 {identity}', title_jp=f'Original {identity}', nsfw=False,
            score=8, source_release='2020-04-03', season='2020-04', status_type='TV',
            rating_count=1000, collection_count=5000, discovery_regions='|日本|', discovery_metadata_version=1)
        values.update(changes)
        return RecommendationAnime.objects.create(bangumi_id=identity, **values)

    def ids(self, **query):
        response = self.client.get(self.url, query)
        self.assertEqual(response.status_code, 200, response.data)
        return [row['bangumi_id'] for row in response.data['results']]

    def test_default_finds_narrative_anime_without_future_or_tiny_samples(self):
        self.work(1, score=9.1)
        self.work(2, source_release='2029-01-01', score=10)
        self.work(3, source_release='1892-10-01', discovery_regions='|法国|', status_type='短片')
        self.work(4, score=10, rating_count=1)
        self.work(5, discovery_regions='|美国|', status_type='剧场版')
        self.work(6, discovery_excluded=True)
        self.assertEqual(self.ids(), [1])
        self.assertEqual(set(self.ids(scope='all', sort='newest')), set(range(1, 7)))

    def test_exact_search_and_direct_detail_keep_noncurated_and_unknown_works(self):
        self.work(1, title_zh='历史短片', status_type='短片', discovery_regions='', rating_count=None, source_release='')
        self.assertEqual(self.ids(q='1'), [1])
        self.assertEqual(self.ids(q='历史短片'), [1])
        self.assertEqual(self.client.get(self.url+'1/').status_code, 200)
        self.assertEqual(self.ids(), [])

    def test_score_sort_stays_raw_while_merit_uses_confidence(self):
        self.work(1, score=10, rating_count=100)
        self.work(2, score=9, rating_count=10000)
        self.assertEqual(self.ids(sort='score'), [1, 2])
        self.assertEqual(self.ids(sort='merit'), [2, 1])
        self.assertEqual(self.ids(sort='score', min_votes='200'), [2])

    def test_recent_grace_does_not_inflate_rating_sort(self):
        self.work(1, source_release='2026-11-20', rating_count=4, score=10)
        self.assertEqual(self.ids(sort='newest'), [1])
        self.assertEqual(self.ids(sort='score'), [])
        self.assertEqual(self.ids(sort='merit'), [])
        self.assertEqual(self.ids(sort='score', min_votes='0'), [1])

    def test_date_precision_never_claims_current_year_or_month_has_aired(self):
        self.work(1, source_release='2026')
        self.work(2, source_release='2026-12')
        self.work(3, source_release='2027-01-01', rating_count=None)
        self.assertEqual(self.ids(sort='newest'), [])
        self.assertEqual(self.ids(release='upcoming', sort='newest'), [3])
        self.assertEqual(self.ids(release='upcoming'), [3])
        self.assertEqual(self.client.get(self.url, {'release':'upcoming', 'sort':'score'}).status_code, 400)
        for identity in (1, 2):
            self.assertEqual(self.client.get(self.url+f'{identity}/').data['item']['release_state'], 'uncertain')
        self.assertEqual(release_bounds('2026-02-31'), (None, None))

    def test_popularity_does_not_turn_unknown_into_zero(self):
        self.work(1, collection_count=None); self.work(2, collection_count=0); self.work(3, collection_count=900)
        self.assertEqual(self.ids(sort='popular'), [3, 2, 1])
        self.assertIsNone(self.client.get(self.url+'1/').data['item']['collection_count'])

    def test_cursors_bind_scope_threshold_and_date_and_page_without_duplicates(self):
        for identity in range(1, 53):
            self.work(identity, score=7+(identity%7)/10, collection_count=identity*10)
        for sort in ('merit', 'newest', 'oldest', 'score', 'popular'):
            first = self.client.get(self.url, {'sort': sort}).data
            second = self.client.get(self.url, {'sort': sort, 'cursor': first['next']}).data
            self.assertEqual(len(second['results']), 24)
            self.assertFalse({r['bangumi_id'] for r in first['results']} & {r['bangumi_id'] for r in second['results']})
            previous = self.client.get(self.url, {'sort': sort, 'cursor': second['previous']}).data
            self.assertEqual(previous['results'], first['results'])
            self.assertEqual(self.client.get(self.url, {'sort': sort, 'cursor': first['next'], 'min_votes': '200'}).status_code, 400)

    def test_source_metadata_preserves_real_counts_regions_and_date(self):
        raw = {'id': 1, 'score_details': {str(n): n for n in range(1, 11)},
               'favorite': {'wish': 1, 'done': 2, 'doing': 3, 'on_hold': 4, 'dropped': 5},
               'meta_tags': ['日本', 'TV'], 'date': '2020-05-17'}
        metadata = source_metadata(raw)
        self.assertEqual((metadata['rating_count'], metadata['collection_count'], metadata['source_release']), (55, 15, '2020-05-17'))
        self.assertEqual(source_metadata({'name': '日本 TV', 'tags': ['日本']})['discovery_regions'], '')
        self.assertIsNone(source_metadata({'score_details': {'10': True}})['rating_count'])
        self.assertEqual(source_metadata({'rating': {'total': 0}})['rating_count'], 0)
        identity, values = normalize_row({'bangumi_id': 1, 'title_zh': '测试', **metadata})
        upsert_anime(identity, values)
        row = RecommendationAnime.objects.get(bangumi_id=1)
        self.assertEqual(row.discovery_release_start, date(2020, 5, 17))
        self.assertEqual(row.rating_count, 55)

    def test_metadata_backfill_dry_run_is_readonly_and_apply_updates_existing_only(self):
        row = self.work(1, rating_count=None, source_release='', discovery_regions='')
        source = {'id': 1, 'type': 2, 'date': '2020-05-17', 'meta_tags': ['日本'], 'rating': {'total': 350}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'subject.jsonlines'
            path.write_text(json.dumps(source)+'\n'+json.dumps({**source, 'id': 2}), encoding='utf-8')
            output = io.StringIO()
            call_command('refresh_discovery_metadata', archive=str(path), stdout=output)
            row.refresh_from_db(); self.assertIsNone(row.rating_count)
            call_command('refresh_discovery_metadata', archive=str(path), apply=True, batch_size=1, stdout=output)
        row.refresh_from_db()
        self.assertEqual((row.rating_count, row.discovery_release_start), (350, date(2020, 5, 17)))
        self.assertEqual(RecommendationAnime.objects.count(), 1)

    def test_private_overlay_is_owner_bound_bounded_and_readonly(self):
        self.work(1); self.work(2)
        shared = Anime.objects.create(bgm_id=1, chinese_title='作品 1', airing_period='2020-04')
        own = UserAnimeRecord.objects.create(user=self.user, anime=shared, watch_status='completed', review='秘密长评', personal_score=9.3)
        UserAnimeRecord.objects.create(user=self.other, anime=shared, watch_status='watching')
        self.assertEqual(self.client.get(self.url+'journal/', {'ids': '1,2'}).status_code, 401)
        self.client.force_authenticate(self.user)
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(self.url+'journal/', {'ids': '1,2'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['owner_id'], self.user.pk)
        self.assertEqual(response.data['results'], [{'bangumi_id': 1, 'record_id': own.pk, 'watch_status': 'completed'}, {'bangumi_id': 2, 'record_id': None, 'watch_status': None}])
        text = str(response.data)
        self.assertNotIn('秘密', text); self.assertNotIn('personal_score', text)
        sql = '\n'.join(q['sql'].lower() for q in queries)
        self.assertNotIn('count(', sql); self.assertNotIn('"review"', sql)
        for invalid in ('', '1,1', '0', '2147483648', ','.join(str(i) for i in range(1,26))):
            self.assertEqual(self.client.get(self.url+'journal/', {'ids': invalid}).status_code, 400)

    def test_want_keeps_existing_record_and_other_owners_unchanged(self):
        self.work(1)
        shared = Anime.objects.create(bgm_id=1, chinese_title='作品 1', airing_period='2020-04')
        own = UserAnimeRecord.objects.create(user=self.user, anime=shared, watch_status='completed', review='长评'*100, personal_score=9.3)
        other = UserAnimeRecord.objects.create(user=self.other, anime=shared, watch_status='watching')
        before = list(UserAnimeRecord.objects.order_by('pk').values())
        self.client.force_authenticate(self.user)
        response = self.client.post(self.url+'1/want/', {}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['record_id'], own.pk)
        self.assertFalse(response.data['created'])
        self.assertEqual(list(UserAnimeRecord.objects.order_by('pk').values()), before)
        self.assertEqual(self.client.post(self.url+'1/want/', {'watch_status': 'plan'}, format='json').status_code, 400)

    def test_explicit_want_is_idempotent_and_never_creates_plan_or_curation(self):
        self.work(1)
        self.client.force_authenticate(self.user)
        first = self.client.post(self.url+'1/want/', {}, format='json')
        self.assertEqual(first.status_code, 201, first.data)
        second = self.client.post(self.url+'1/want/', {}, format='json')
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.data['record_id'], second.data['record_id'])
        record = UserAnimeRecord.objects.get(user=self.user)
        self.assertEqual((record.watch_status, record.review, record.personal_score), ('plan', '', None))
        self.assertFalse(hasattr(record, 'watch_plan'))

    def test_alias_overlay_uses_verified_identity_and_removed_works_are_not_writable(self):
        work = self.work(1)
        shared = Anime.objects.create(chinese_title='作品 1', japanese_title=work.title_jp, airing_period=work.season)
        record = UserAnimeRecord.objects.create(user=self.user, anime=shared, watch_status='watching')
        bind_record(user_id=self.user.pk, record_id=record.pk, target_id=work.bangumi_id, source='user_confirmed')
        self.client.force_authenticate(self.user)
        overlay = self.client.get(self.url+'journal/', {'ids': '1'}).data
        self.assertEqual(overlay['results'][0]['record_id'], record.pk)
        work.nsfw = True; work.save(update_fields=['nsfw'])
        self.assertEqual(self.client.get(self.url+'journal/', {'ids': '1'}).data['results'], [])
        self.assertEqual(self.client.post(self.url+'1/want/', {}, format='json').status_code, 404)

    @skipUnless(connection.vendor == 'postgresql', 'Requires isolated PostgreSQL planner')
    def test_default_merit_has_bounded_index_plan(self):
        from anime.test_showcase_visibility import require_local_postgres
        from recommendations.discovery_views import public_catalog, LIST_FIELDS
        require_local_postgres()
        rows = []
        for i in range(2000):
            row = RecommendationAnime(bangumi_id=1800000000+i, title_zh=f'B2 索引探针 {i}', nsfw=False,
                score=8, rating_count=1000, source_release='2020-04-03', discovery_regions='|日本|', discovery_type='TV')
            for key, value in projections(row).items():
                setattr(row, key, value)
            rows.append(row)
        RecommendationAnime.objects.bulk_create(rows, batch_size=500)
        with connection.cursor() as cursor:
            cursor.execute('ANALYZE recommendations_recommendationanime')
        query = public_catalog().filter(discovery_type__in=('TV','WEB','OVA','剧场版'), discovery_excluded=False,
            discovery_regions__contains='|日本|', rating_count__gte=100, discovery_release_end__lte=date(2026,12,4))
        plan = query.only(*LIST_FIELDS).order_by('-discovery_merit', 'bangumi_id')[:25].explain(analyze=True)
        self.assertIn('discovery_merit_idx', plan)
        self.assertIn('Limit', plan)
