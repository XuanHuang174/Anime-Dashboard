from datetime import datetime,timedelta,timezone as utc
from unittest.mock import patch
from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from anime.models import Anime,UserAnimeRecord
from recommendations.binding import bind_record
from recommendations.models import RecommendationAnime
from recommendations.season_views import private_membership
from .test_season_c2 import SeasonAPITests,NOW


class SeasonJournalTests(APITransactionTestCase):
    work=SeasonAPITests.work
    publish=SeasonAPITests.publish

    def setUp(self):
        clock=patch('django.utils.timezone.now',return_value=NOW);clock.start();self.addCleanup(clock.stop)
        self.user=get_user_model().objects.create_user(username='c3-owner')
        self.other=get_user_model().objects.create_user(username='c3-other')

    def record(self,identity,status='plan',user=None,alias=False):
        work=RecommendationAnime.objects.get(bangumi_id=identity)
        anime=Anime.objects.create(bgm_id=None if alias else identity,chinese_title=work.title_zh,japanese_title=work.title_jp,airing_period=work.season)
        record=UserAnimeRecord.objects.create(user=user or self.user,anime=anime,watch_status=status,personal_score=9.4,review='C3 私人长评保留')
        if alias:bind_record(user_id=record.user_id,record_id=record.pk,target_id=identity,source='user_confirmed')
        return record

    def get(self,**params):return self.client.get('/api/season/mine/',{'mine':'active',**params})

    def test_private_scope_filters_full_quarter_before_pagination_and_is_read_only(self):
        self.work(1)
        for i in range(100,126):self.work(i);self.record(i)
        self.client.force_authenticate(self.user)
        with CaptureQueriesContext(connection) as queries:response=self.get()
        self.assertEqual(response.status_code,200,response.data)
        self.assertEqual(response.data['count'],26);self.assertEqual(len(response.data['results']),24)
        self.assertEqual(response.data['owner_id'],self.user.pk)
        second=self.get(page=2,snapshot=response.data['snapshot'])
        self.assertEqual([r['bangumi_id'] for r in second.data['results']],[124,125])
        sql='\n'.join(q['sql'].lower() for q in queries)
        for forbidden in ('"review"','"personal_score"','"custom_tags"','insert into','update ','delete from'):
            self.assertNotIn(forbidden,sql)
        self.assertNotIn('C3 私人长评',str(response.data))

    def test_authentication_scope_and_snapshot_are_owner_bound(self):
        self.assertEqual(self.get().status_code,401)
        self.assertEqual(self.client.get('/api/season/',{'mine':'active'}).status_code,400)
        self.client.force_authenticate(self.user);first=self.get().data
        self.client.force_authenticate(self.other)
        self.assertEqual(self.get(snapshot=first['snapshot']).status_code,409)
        self.assertNotEqual(self.get().data['snapshot'],first['snapshot'])
        for params in ({'mine':'all'},{'mine':'private'},{'owner_id':self.user.pk}):self.assertEqual(self.get(**params).status_code,400)
        self.assertEqual(self.client.post('/api/season/mine/',{}).status_code,405)

    def test_watch_status_changes_invalidate_private_page_but_reviews_do_not(self):
        self.work(100);record=self.record(100)
        self.client.force_authenticate(self.user);first=self.get().data
        UserAnimeRecord.objects.filter(pk=record.pk).update(review='新的私人长评',personal_score=8.2)
        self.assertEqual(self.get(snapshot=first['snapshot']).status_code,200)
        UserAnimeRecord.objects.filter(pk=record.pk).update(watch_status='completed')
        self.assertEqual(self.get(snapshot=first['snapshot']).status_code,409)
        self.assertEqual(self.get().data['count'],0)
        self.assertEqual(self.get(mine='completed').data['count'],1)

    def test_scope_uses_current_verified_identity_and_never_title_guessing(self):
        self.work(100);self.work(101,recommendation_eligible=False)
        alias=self.record(100,'watching',alias=True);self.record(101,'on_hold')
        self.client.force_authenticate(self.user)
        self.assertEqual(self.get(mine='watching').data['count'],1)
        self.assertEqual(self.get(mine='on_hold').data['count'],1)
        self.assertEqual(self.get().data['count'],1)
        UserAnimeRecord.objects.filter(pk=alias.pk).update(private_chinese_title='身份资料发生变化',metadata_initialized=True)
        self.assertEqual(self.get(mine='watching').data['count'],0)
        self.assertEqual(UserAnimeRecord.objects.count(),2)

    def test_week_counts_and_cross_season_reference_follow_only_own_status(self):
        self.work(100);self.work(101,source_release='2026-04',season='2026-04');self.work(102)
        self.record(100,'watching');self.record(101);self.record(102,user=self.other)
        self.publish({1:[100,101,102]});self.client.force_authenticate(self.user)
        season=self.get().data;self.assertEqual(season['count'],1);self.assertEqual(season['reference_count'],1)
        week=self.get(view='week',day=1).data
        self.assertEqual(week['count'],2);self.assertEqual(week['days'][0]['count'],2)
        self.assertTrue(all(r['broadcast_time'] is None for r in week['results']))
        self.assertFalse(week['reference_confirmed_ongoing'])
        RecommendationAnime.objects.filter(bangumi_id=101).update(nsfw=True)
        self.assertEqual(self.get(view='week',day=1).data['count'],1)

    def test_concurrent_membership_change_fails_closed(self):
        self.work(100);record=self.record(100);self.client.force_authenticate(self.user)
        original=private_membership
        calls=0
        def changed(user,ids):
            nonlocal calls
            calls+=1
            return original(user,ids) if calls==1 else {100:(record.pk,'completed')}
        with patch('recommendations.season_views.private_membership',side_effect=changed):self.assertEqual(self.get().status_code,409)

    def test_new_year_uses_shanghai_quarter_and_does_not_reuse_week_for_history(self):
        self.work(100);self.work(101,season='2027-01',source_release='2027-01')
        self.publish({1:[100,101]})
        with patch('django.utils.timezone.now',return_value=datetime(2026,12,31,16,30,tzinfo=utc.utc)):
            response=self.client.get('/api/season/').data
            self.assertEqual((response['options']['year'],response['options']['quarter']),(2027,1))
            self.assertEqual([r['bangumi_id'] for r in response['results']],[101])
            history=self.client.get('/api/season/',{'year':2026,'quarter':10,'view':'week','day':1}).data
            self.assertEqual(history['results'],[]);self.assertFalse(history['calendar']['available_for_selection'])

    def test_source_age_boundary_never_writes_or_renews_observation_on_get(self):
        self.work(100);self.publish({1:[100]},at=NOW-timedelta(hours=72))
        fresh=self.client.get('/api/season/',{'view':'week','day':1}).data
        self.assertTrue(fresh['calendar']['available_for_selection'])
        with patch('django.utils.timezone.now',return_value=NOW+timedelta(seconds=1)):
            stale=self.client.get('/api/season/',{'view':'week','day':1}).data
        self.assertEqual(stale['calendar']['observed_at'],fresh['calendar']['observed_at'])
        self.assertFalse(stale['calendar']['available_for_selection']);self.assertEqual(stale['results'],[])
