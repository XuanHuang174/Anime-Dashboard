import copy
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.core.cache import caches
from rest_framework.test import APITransactionTestCase

from anime.models import Anime,UserAnimeRecord,WatchPlan,WatchPlanQueue,PlanCalendarSubscription
from recommendations.models import RecommendationAnime
from recommendations.airing_models import AiringSnapshot,AiringState
from recommendations.catalog_refresh import digest
from recommendations.season_calendar import publish_calendar,snapshot_body
from .test_airing_f1 import NOW,bundle,build,rehash
from .test_airing_f1 import catalog
from recommendations.airing_schedule import publish_schedule


class AiringWorkspaceTests(APITransactionTestCase):
    def setUp(self):
        caches['throttle'].clear()
        clock=patch('recommendations.airing_views.timezone.now',return_value=NOW);clock.start();self.addCleanup(clock.stop)
        self.user=get_user_model().objects.create_user('f2-owner')
        self.other=get_user_model().objects.create_user('f2-other')
        self.work=RecommendationAnime.objects.create(bangumi_id=100,title_zh='测试 第二季',title_jp='テスト 第2期',nsfw=False,
            season='2026-10',status_type='TV',discovery_regions='|日本|',source_release='2026-10-01',discovery_metadata_version=1,
            tags='日常',rating_count=1000)
        source=bundle()
        self.body=build(source)
        self.publish(self.body)
        raw=[{'weekday':{'id':n},'items':[{'id':100,'type':2,'air_weekday':n}] if n==7 else []} for n in range(1,8)]
        publish_calendar(snapshot_body(raw,'a'*64,NOW))
        anime=Anime.objects.create(bgm_id=100,chinese_title='测试 第二季',japanese_title='テスト 第2期',airing_period='2026-10')
        self.record=UserAnimeRecord.objects.create(user=self.user,anime=anime,watch_status='watching',review='不能出现在日历中的私人长评',personal_score='9.3')
        self.other_record=UserAnimeRecord.objects.create(user=self.other,anime=anime,watch_status='watching',review='另一个账号的秘密')
        self.queue=WatchPlanQueue.objects.create(user=self.user)
        self.plan=WatchPlan.objects.create(record=self.record,queue=self.queue,purpose='continue',planned_for='2026-12-07',note='不能出现在日历的计划备注')

    def publish(self,body):
        row=AiringSnapshot.objects.create(pk=body['id'],body=body,observed_at=body['observed_at'])
        AiringState.objects.update_or_create(pk=1,defaults={'current':row,'revision':1})

    def get(self,query='',private=False):return self.client.get('/api/airing/'+('mine/' if private else '')+query)

    def test_public_read_ignores_auth_and_never_queries_or_outputs_private_data(self):
        self.client.force_authenticate(self.user)
        with CaptureQueriesContext(connection) as queries:r=self.get('?date=2026-12-07&span=day')
        self.assertEqual(r.status_code,200)
        self.assertNotIn('owner_id',r.data);self.assertNotIn('record_id',str(r.data))
        self.assertEqual(len(r.data['results']),1)
        self.assertFalse(any('useranimerecord' in q['sql'].lower() or 'watchplan' in q['sql'].lower() for q in queries))
        self.assertIn('no-store',r['Cache-Control']);self.assertEqual(r['Referrer-Policy'],'no-referrer')

    def test_cross_day_grouping_and_tokyo_zone(self):
        r=self.get('?date=2026-12-07&span=day')
        self.assertEqual(r.data['results'][0]['date'],'2026-12-07')
        body=copy.deepcopy(self.body);body['events'][0].update(start='2026-12-06T15:25:00+00:00',end='2026-12-06T15:55:00+00:00');body=rehash(body)
        self.publish(body)
        self.assertEqual(self.get('?date=2026-12-06&span=day').data['count'],1)
        self.assertEqual(self.get('?date=2026-12-07&span=day&tz=Asia/Tokyo').data['count'],1)
        self.assertEqual(self.get('?date=2026-12-07&span=day').data['count'],0)

    def test_stale_and_missing_sources_do_not_invent_times_or_cancel_plans(self):
        with patch('recommendations.airing_views.timezone.now',return_value=NOW+timedelta(days=2)):
            r=self.get('?date=2026-12-07&span=day')
        self.assertEqual(r.data['source']['status'],'stale');self.assertEqual(r.data['results'][0]['state'],'reference')
        AiringState.objects.update(current=None)
        self.client.force_authenticate(self.user)
        r=self.get('?date=2026-12-07&span=day',private=True)
        self.assertEqual(r.data['source']['status'],'missing')
        self.assertEqual([x['kind'] for x in r.data['results']],['plan'])
        self.plan.refresh_from_db();self.assertEqual(self.plan.planned_for,'2026-12-07')

    def test_same_episode_multiple_channels_once_and_cancellation_is_not_availability(self):
        body=copy.deepcopy(self.body);body['events'].append(body['events'][0]|{'pid':2,'key':'syoboi:2','channel_name':'AT-X'})
        self.publish(rehash(body))
        r=self.get('?date=2026-12-07&span=day');self.assertEqual(r.data['count'],1);self.assertEqual(len(r.data['results'][0]['channels']),2)
        for event in body['events']:event['deleted']=True
        body['canonical']=[];self.publish(rehash(body))
        r=self.get('?date=2026-12-07&span=day').data['results'][0]
        self.assertEqual(r['state'],'cancelled');self.assertIsNone(r['start'])

    def test_private_calendar_is_owner_only_and_all_day_plans_keep_civil_date(self):
        self.assertEqual(self.get(private=True).status_code,401)
        self.client.force_authenticate(self.user)
        r=self.get('?date=2026-12-07&span=day&tz=Asia/Tokyo',private=True)
        self.assertEqual(r.status_code,200);self.assertEqual(r.data['owner_id'],self.user.pk)
        self.assertEqual([x['kind'] for x in r.data['results']],['plan','broadcast'])
        self.assertEqual(r.data['results'][0]['date'],'2026-12-07');self.assertTrue(r.data['results'][0]['all_day'])
        self.assertEqual(r.data['results'][1]['record_id'],self.record.pk)
        for forbidden in ('私人长评','另一个账号的秘密','计划备注','personal_score','note'):
            self.assertNotIn(forbidden,str(r.data))
        self.assertFalse(PlanCalendarSubscription.objects.exists())

    def test_watching_filter_reacts_to_state_change_without_any_write(self):
        self.client.force_authenticate(self.user)
        self.assertEqual(self.get('?date=2026-12-07&layers=broadcast',private=True).data['count'],1)
        UserAnimeRecord.objects.filter(pk=self.record.pk).update(watch_status='on_hold')
        with CaptureQueriesContext(connection) as queries:r=self.get('?date=2026-12-07&layers=broadcast',private=True)
        self.assertEqual(r.data['count'],0)
        self.assertFalse(any(q['sql'].lstrip().upper().startswith(('INSERT','UPDATE','DELETE')) for q in queries))
        self.assertEqual(self.get('?date=2026-12-07&layers=broadcast&mine=on_hold',private=True).data['count'],1)

    def test_plans_with_unknown_precision_are_counted_not_created_at_midnight(self):
        self.client.force_authenticate(self.user)
        WatchPlan.objects.filter(pk=self.plan.pk).update(planned_for='2026-12')
        r=self.get('?date=2026-12-07&layers=plans',private=True)
        self.assertEqual(r.data['results'],[]);self.assertEqual(r.data['plan_coverage']['without_exact_date'],1)

    def test_pagination_pins_source_and_user_but_accepts_no_extra_query_fields(self):
        for query in ('?mine=watching','?owner_id=1','?tz=UTC','?date=2026-02-30','?date=2026-12-07&date=2026-12-08','?page=2'):
            self.assertEqual(self.get(query).status_code,400,query)
        self.client.force_authenticate(self.user)
        r=self.get('?date=2026-12-07',private=True)
        token=r.data['snapshot']
        self.client.force_authenticate(self.other)
        self.assertEqual(self.get('?date=2026-12-07&snapshot='+token,private=True).status_code,409)
        self.client.force_authenticate(self.user)
        WatchPlan.objects.filter(pk=self.plan.pk).update(planned_for='2026-12-08')
        self.assertEqual(self.get('?date=2026-12-07&snapshot='+token,private=True).status_code,409)

    def test_detail_is_public_bounded_and_rechecks_current_catalog(self):
        r=self.client.get('/api/airing/100/')
        self.assertEqual(r.status_code,200);self.assertEqual(r.data['count'],1)
        self.assertEqual(self.client.get('/api/airing/100/?owner=1').status_code,400)
        RecommendationAnime.objects.filter(pk=self.work.pk).update(nsfw=True)
        self.assertEqual(self.client.get('/api/airing/100/').status_code,404)
        self.assertEqual(self.get('?date=2026-12-07').data['results'],[])

    def test_weekday_cycle_reference_never_becomes_zero_hour_episode(self):
        body=copy.deepcopy(self.body);body['events']=[];body['canonical']=[];self.publish(rehash(body))
        r=self.get('?date=2026-12-06')
        self.assertEqual(r.data['results'],[])
        self.assertEqual(r.data['references'][0]['precision'],'cycle')
        self.assertNotIn('start',r.data['references'][0])

    def test_home_upcoming_filter_applies_before_pagination(self):
        body=copy.deepcopy(self.body);rows=[]
        for n in range(1,27):
            start=NOW+timedelta(hours=1) if n==26 else NOW-timedelta(days=2,minutes=n)
            rows.append(body['events'][0]|{'pid':n,'key':f'syoboi:{n}','episode':n,'start':start.isoformat(),'end':(start+timedelta(minutes=30)).isoformat()})
        body.update(events=rows,canonical=[row['key'] for row in rows]);self.publish(rehash(body))
        self.client.force_authenticate(self.user)
        r=self.get('?date=2026-12-06&layers=broadcast&upcoming=1',private=True)
        self.assertEqual(r.status_code,200);self.assertEqual(r.data['count'],1);self.assertEqual(r.data['results'][0]['episode'],26)

    def test_unobserved_and_conflicting_sources_are_distinct_from_cancellation(self):
        body=copy.deepcopy(self.body);body['events']=[];body['canonical']=[]
        self.publish(rehash(body))
        row=AiringState.objects.get().current
        row.changes={'unobserved_rows':self.body['events']};row.save(update_fields=['changes'])
        r=self.get('?date=2026-12-07')
        self.assertEqual(r.data['results'],[]);self.assertEqual(r.data['references'][0]['precision'],'unobserved')
        self.assertEqual(self.plan.planned_for,'2026-12-07')

    def test_missing_observation_is_carried_across_publications_without_cancellation(self):
        for minute in (1,2):
            body=copy.deepcopy(self.body);body.update(events=[],canonical=[],observed_at=(NOW+timedelta(minutes=minute)).isoformat());body=rehash(body)
            state=AiringState.objects.get()
            publish_schedule(body,expected_revision=state.revision,catalog_rows=catalog)
            stored=AiringState.objects.get().current.changes
            self.assertEqual(stored['cancelled'],[]);self.assertEqual(len(stored['unobserved_rows']),1)
        self.assertEqual(self.get('?date=2026-12-07').data['references'][0]['precision'],'unobserved')

    def test_private_scope_filters_all_candidates_before_pagination(self):
        body=copy.deepcopy(self.body)
        for n in range(101,128):
            work=RecommendationAnime.objects.create(bangumi_id=n,title_zh=f'作品{n}',title_jp=f'Original{n}',nsfw=False,season='2026-10',status_type='TV',discovery_regions='|日本|',source_release='2026-10-01',discovery_metadata_version=1)
            event=body['events'][0]|{'pid':n,'key':f'syoboi:{n}','bangumi_id':n}
            body['events'].append(event);body['canonical'].append(event['key'])
            if n==127:
                anime=Anime.objects.create(bgm_id=n,chinese_title=work.title_zh,japanese_title=work.title_jp,airing_period=work.season)
                UserAnimeRecord.objects.create(user=self.user,anime=anime,watch_status='watching')
        self.publish(rehash(body));self.client.force_authenticate(self.user)
        data=self.get('?date=2026-12-07&layers=broadcast',private=True).data
        self.assertEqual(data['count'],2);self.assertIn(127,[row['item']['bangumi_id'] for row in data['results']])

    def test_historical_platform_references_do_not_expand_dated_candidates(self):
        historical=[RecommendationAnime(bangumi_id=200000+n,title_zh=f'历史作品{n}',title_jp=f'Old {n}',nsfw=False,
                    season='1999-01',discovery_year=1999,discovery_month=1,discovery_type='TV',discovery_regions='|日本|') for n in range(1001)]
        RecommendationAnime.objects.bulk_create(historical)
        current=RecommendationAnime.objects.create(bangumi_id=101,title_zh='当季周期参考',title_jp='Current cycle',nsfw=False,
                    season='2026-10',source_release='2026-10-01',status_type='TV',discovery_regions='|日本|')
        body=copy.deepcopy(self.body)
        body['platforms']=[{'bangumi_id':work.bangumi_id,'site':'official','site_title':'官方平台','regions':['JP'],
                           'begin':None,'cycle':None,'precision':'platform_reference','source':'bangumi-data'} for work in historical]
        body['cycles'].append({'bangumi_id':101,'anchor':'2026-10-01T00:00:00+00:00','interval':'P7D',
                               'precision':'cycle_reference','source':'bangumi-data'})
        self.publish(rehash(body))
        response=self.get('?date=2026-12-07')
        self.assertEqual(response.status_code,200,response.data)
        self.assertEqual(response.data['count'],1)
        self.assertEqual([r['item']['bangumi_id'] for r in response.data['references']],[101])
        self.assertEqual(response.data['references'][0]['precision'],'cycle')
        self.client.force_authenticate(self.user)
        self.assertEqual(self.get('?date=2026-12-07&layers=broadcast',private=True).status_code,200)
        # Direct details still expose a historical work's own reference; the
        # fix must not remove valid source information from that work.
        detail=self.client.get('/api/airing/200000/')
        self.assertEqual(detail.status_code,200)
        self.assertEqual(detail.data['references'][0]['platforms'][0]['site'],'official')
