from datetime import timedelta
from unittest.mock import patch
import io,json
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from anime.models import Anime,UserAnimeRecord
from recommendations.binding import bind_record
from recommendations.models import RecommendationAnime
from recommendations.ranking_models import RankingState
from recommendations.season_views import private_membership
from recommendations.ranking_sources import catalog_fingerprint
from .test_rankings_d1 import RankingFixture,NOW


class RankingJournalTests(RankingFixture,APITransactionTestCase):
    def setUp(self):
        super().setUp()
        self.user=get_user_model().objects.create_user(username='d3-owner')
        self.other=get_user_model().objects.create_user(username='d3-other')

    def record(self,identity,status='plan',user=None,alias=False):
        work=RecommendationAnime.objects.get(bangumi_id=identity)
        anime=Anime.objects.create(bgm_id=None if alias else identity,chinese_title=work.title_zh,japanese_title=work.title_jp,airing_period=work.season)
        row=UserAnimeRecord.objects.create(user=user or self.user,anime=anime,watch_status=status,personal_score=9.3,review='D3 private review')
        if alias:bind_record(user_id=row.user_id,record_id=row.pk,target_id=identity,source='user_confirmed')
        return row

    def get(self,**params):return self.client.get('/api/rankings/mine/',{'mine':'uncollected',**params})

    def test_filter_entire_top100_then_page_preserving_public_rank_and_no_refill(self):
        for i in range(1,131):self.work(i,score=8,collection=1000+i)
        for i in range(1,31):self.record(i,'completed')
        self.record(110,'plan');self.publish();self.client.force_authenticate(self.user)
        first=self.get(mine='hide_completed').data
        self.assertEqual((first['count'],first['public_count'],first['eligible_count']),(70,100,130))
        self.assertEqual([r['rank'] for r in first['results']],list(range(31,51)))
        second=self.get(mine='hide_completed',page=2,context=first['context']).data
        self.assertEqual([r['rank'] for r in second['results']],list(range(51,71)))
        self.assertEqual(self.get(mine='plan').data['count'],0)
        self.assertEqual(self.get(mine='completed').data['count'],30)
        self.assertEqual(self.get(board='follow',mine='plan').data['results'][0]['bangumi_id'],110)
        self.assertEqual(self.get(board='follow',mine='plan').data['results'][0]['rank'],21)

    def test_private_reads_are_owner_bound_read_only_and_do_not_read_reviews(self):
        self.work(1);self.record(1,'watching');self.publish()
        self.assertEqual(self.get().status_code,401)
        self.client.force_authenticate(self.user)
        with CaptureQueriesContext(connection) as queries:response=self.get(mine='watching')
        self.assertEqual(response.status_code,200,response.data)
        self.assertIn('no-store',response['Cache-Control']);self.assertEqual(response.data['owner_id'],self.user.pk)
        sql='\n'.join(q['sql'].lower() for q in queries)
        for key in ('"review"','"personal_score"','"custom_tags"','insert into','update ','delete from'):self.assertNotIn(key,sql)
        self.assertNotIn('D3 private review',str(response.data))
        self.client.force_authenticate(self.other)
        self.assertEqual(self.get(mine='watching',context=response.data['context']).status_code,409)
        self.assertEqual(self.get(mine='watching').data['count'],0)
        for params in ({'owner_id':self.user.pk},{'mine':'invalid'},{'mine':'watching','sample':'all'}):self.assertEqual(self.get(**params).status_code,400)
        self.assertEqual(self.client.post('/api/rankings/mine/',{}).status_code,405)

    def test_public_counts_and_stats_ignore_private_records_and_private_query_is_rejected(self):
        self.work(1);self.publish();before=self.client.get('/api/rankings/stats/').data
        self.record(1,'completed');self.client.force_authenticate(self.user)
        after=self.client.get('/api/rankings/stats/').data
        self.assertEqual(before,after)
        for path in ('','stats/','explore/','status/'):
            self.assertEqual(self.client.get('/api/rankings/'+path,{'mine':'completed'}).status_code,400)
        self.assertFalse(after['policy']['private_data_used']);self.assertNotIn('owner_id',after)

    def test_status_change_expires_private_context_but_review_does_not_and_aliases_are_verified(self):
        self.work(1);record=self.record(1,'watching',alias=True);self.publish();self.client.force_authenticate(self.user)
        first=self.get(mine='watching').data
        self.assertEqual(first['count'],1)
        UserAnimeRecord.objects.filter(pk=record.pk).update(review='other',personal_score=1)
        self.assertEqual(self.get(mine='watching',context=first['context']).status_code,200)
        UserAnimeRecord.objects.filter(pk=record.pk).update(watch_status='completed')
        self.assertEqual(self.get(mine='watching',context=first['context']).status_code,409)
        self.assertEqual(self.get(mine='watching').data['count'],0)
        UserAnimeRecord.objects.filter(pk=record.pk).update(private_chinese_title='stale identity',metadata_initialized=True)
        self.assertEqual(self.get(mine='completed').data['count'],0)
        self.assertEqual(self.get().data['count'],1)

    def test_membership_race_fails_closed(self):
        self.work(1);record=self.record(1);self.publish();self.client.force_authenticate(self.user)
        with patch('recommendations.ranking_views.private_membership',side_effect=[{1:(record.pk,'plan')},{}]):
            self.assertEqual(self.get(mine='plan').status_code,409)

    def test_source_status_is_public_local_read_only_and_detects_pending_catalog_changes(self):
        self.work(1);self.publish();self.client.credentials(HTTP_AUTHORIZATION='Bearer invalid')
        with patch('requests.get',side_effect=AssertionError('No upstream')),CaptureQueriesContext(connection) as queries:
            response=self.client.get('/api/rankings/status/')
        self.assertEqual(response.status_code,200,response.data)
        self.assertIn('no-store',response['Cache-Control']);self.assertEqual(response.data['revision'],1)
        sql='\n'.join(q['sql'].lower() for q in queries)
        for key in ('auth_user','anime_useranimerecord','insert into','update ','delete from'):self.assertNotIn(key,sql)
        with patch('recommendations.ranking_views.catalog_fingerprint',side_effect=[catalog_fingerprint(),'changed']):
            self.assertEqual(self.client.get('/api/rankings/status/').status_code,409)
        RecommendationAnime.objects.filter(bangumi_id=1).update(score=9)
        self.assertEqual(self.client.get('/api/rankings/status/').status_code,503)
        self.assertEqual(RankingState.objects.get().revision,1)

    def test_catalog_refresh_then_new_publication_switches_all_views_and_expires_old_proofs(self):
        self.work(1);record=self.record(1);self.publish();self.client.force_authenticate(self.user)
        old_public=self.client.get('/api/rankings/').data;old_private=self.get(mine='plan').data
        self.raw[0].update(score=9,name='D1 作品 1',name_cn='D1 作品 1',date='2020-04-03',platform='TV',nsfw=False)
        archive,sha=self.archive();plan=self.path('catalog.json');receipt=self.path('catalog-receipt.json');backup=self.path('backup.jsonl')
        # Explicit old observation establishes that this pinned archive is newer.
        RecommendationAnime.objects.filter(bangumi_id=1).update(updated_at=NOW-timedelta(days=10))
        call_command('refresh_catalog_archive',archive=archive,sha256=sha,plan=plan,stdout=io.StringIO())
        fingerprint=json.loads(plan.read_text(encoding='utf-8'))['fingerprint']
        call_command('refresh_catalog_archive',archive=archive,sha256=sha,apply_plan=plan,expected_plan=fingerprint,receipt=receipt,backup=backup,stdout=io.StringIO())
        self.assertEqual(self.client.get('/api/rankings/status/').status_code,503)
        ranking_plan=self.path('ranking.json');ranking_receipt=self.path('ranking-receipt.json')
        at=(NOW+timedelta(seconds=1)).isoformat()
        call_command('publish_rankings',archive=archive,sha256=sha,computed_at=at,plan=ranking_plan,stdout=io.StringIO())
        fingerprint=json.loads(ranking_plan.read_text(encoding='utf-8'))['fingerprint']
        call_command('publish_rankings',archive=archive,sha256=sha,apply_plan=ranking_plan,expected_plan=fingerprint,receipt=ranking_receipt,stdout=io.StringIO())
        self.assertEqual(self.client.get('/api/rankings/status/').data['revision'],2)
        self.assertEqual(self.client.get('/api/rankings/',{'context':old_public['context']}).status_code,409)
        self.assertEqual(self.get(mine='plan',context=old_private['context']).status_code,409)
        for path in ('','explore/'):
            self.assertEqual(self.client.get('/api/rankings/'+path).data['results'][0]['score'],9)
        self.assertEqual(self.client.get('/api/rankings/stats/').data['statistics']['sample_count'],1)
        record.refresh_from_db();self.assertEqual(str(record.personal_score),'9.3');self.assertEqual(record.review,'D3 private review')
