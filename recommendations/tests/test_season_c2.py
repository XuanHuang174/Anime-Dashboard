import copy
import hashlib
import io
import json
from pathlib import Path
from uuid import uuid4
from datetime import datetime,timedelta,timezone as utc
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from django.db import connection,connections
from django.conf import settings
from django.core.management import call_command,CommandError
from django.test import TransactionTestCase,override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from recommendations.models import RecommendationAnime
from recommendations.season_calendar import normalize_calendar,snapshot_body,publish_calendar,POLICY
from recommendations.season_models import SeasonCalendarSnapshot,SeasonCalendarState
from recommendations.content_scope import candidate_catalog
from unittest.mock import Mock

NOW=datetime(2026,12,5,12,tzinfo=utc.utc)


def calendar(groups):
    return [{'weekday':{'id':day},'items':[{'id':i,'type':2,'air_weekday':day} for i in groups.get(day,[])]} for day in range(1,8)]


class SourceTests(TransactionTestCase):
    def setUp(self):
        clock=patch('recommendations.season_calendar.timezone.now',return_value=NOW)
        clock.start();self.addCleanup(clock.stop)
    def test_source_validation_keeps_conflicts_out_and_does_not_copy_untrusted_text(self):
        raw=calendar({1:[100],2:[100,101]});raw[1]['items'][-1]['name']='<script>bad</script>'
        entries,diagnostics=normalize_calendar(raw)
        self.assertEqual(entries,[{'bangumi_id':101,'weekday':2}]);self.assertEqual(diagnostics['conflicting_ids'],[100])
        for malformed in ([],raw[:1],raw+[raw[0]],calendar({})):
            with self.assertRaises(ValueError):normalize_calendar(malformed)

    def test_publication_is_monotonic_idempotent_and_preserves_catalog(self):
        before=list(RecommendationAnime.objects.values())
        with patch('recommendations.season_calendar.timezone.now',return_value=NOW):
            body=snapshot_body(calendar({1:[100]}),'a'*64,NOW)
            self.assertTrue(publish_calendar(body)['changed']);self.assertFalse(publish_calendar(body)['changed'])
            old=snapshot_body(calendar({2:[100]}),'b'*64,NOW-timedelta(days=1))
            with self.assertRaises(ValueError):publish_calendar(old)
            forged=copy.deepcopy(body);forged['entries'][0]['weekday']=3
            with self.assertRaises(ValueError):publish_calendar(forged)
        self.assertEqual(SeasonCalendarState.objects.get(pk=1).revision,1)
        self.assertEqual(before,list(RecommendationAnime.objects.values()))

    def test_concurrent_replay_has_one_publication(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL locking')
        body=snapshot_body(calendar({1:[100]}),'a'*64,NOW)
        def run(_):
            try:return publish_calendar(body)
            finally:connections['default'].close()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,range(2)))
        self.assertEqual(sum(r['changed'] for r in results),1)
        self.assertEqual(SeasonCalendarState.objects.get(pk=1).revision,1)

    def test_operator_preview_pins_source_target_and_plan_before_idempotent_apply(self):
        folder=Path(settings.BASE_DIR)/'.tools'/'c2-command-tests'/uuid4().hex
        folder.mkdir(parents=True)
        source=folder/'calendar.json';plan=folder/'plan.json';receipt=folder/'receipt.json';replay=folder/'replay.json'
        raw=json.dumps(calendar({1:[100]})).encode();source.write_bytes(raw)
        args={'input':source,'sha256':hashlib.sha256(raw).hexdigest(),'observed_at':NOW.isoformat(),'stdout':io.StringIO()}
        try:
            call_command('publish_season_calendar',plan=plan,**args)
            self.assertFalse(SeasonCalendarState.objects.exists())
            fingerprint=json.loads(plan.read_text(encoding='utf-8'))['fingerprint']
            with self.assertRaises(CommandError):
                call_command('publish_season_calendar',apply_plan=plan,expected_plan='wrong',receipt=receipt,**args)
            with patch('recommendations.management.commands.publish_season_calendar.target_id',return_value='other-db'):
                with self.assertRaises(CommandError):
                    call_command('publish_season_calendar',apply_plan=plan,expected_plan=fingerprint,receipt=receipt,**args)
            self.assertFalse(SeasonCalendarState.objects.exists())
            call_command('publish_season_calendar',apply_plan=plan,expected_plan=fingerprint,receipt=receipt,**args)
            call_command('publish_season_calendar',apply_plan=plan,expected_plan=fingerprint,receipt=replay,**args)
            self.assertFalse(json.loads(replay.read_text())['changed'])
            self.assertEqual(SeasonCalendarState.objects.get(pk=1).revision,1)
            source.write_bytes(raw+b' ')
            with self.assertRaises(CommandError):call_command('publish_season_calendar',plan=folder/'bad.json',**args)
        finally:
            # Remove only the four explicit disposable files; never a directory tree.
            source.unlink(missing_ok=True)
            plan.unlink(missing_ok=True)
            receipt.unlink(missing_ok=True)
            replay.unlink(missing_ok=True)

    def test_existing_daily_reader_reuses_only_public_source_without_new_mail_or_catalog_writes(self):
        import json
        from anime.daily_push import fetch_today_bangumi_items
        raw=calendar({6:[100]});response=Mock()
        response.json.return_value=raw;response.content=json.dumps(raw).encode()
        with patch('requests.post',side_effect=AssertionError('Source observation cannot send mail')):
            result=fetch_today_bangumi_items(request_get=Mock(return_value=response))
        self.assertEqual(result,raw[5]['items']);self.assertEqual(SeasonCalendarSnapshot.objects.count(),1)
        self.assertFalse(RecommendationAnime.objects.exists())
        old=SeasonCalendarState.objects.get(pk=1).current_id
        response.json.return_value=raw[5:6];response.content=json.dumps(raw[5:6]).encode()
        self.assertEqual(fetch_today_bangumi_items(request_get=Mock(return_value=response)),raw[5]['items'])
        self.assertEqual(SeasonCalendarState.objects.get(pk=1).current_id,old)


@override_settings(AWS_S3_CUSTOM_DOMAIN='media.example.test')
class SeasonAPITests(APITransactionTestCase):
    def setUp(self):
        self.clock=patch('recommendations.season_views.timezone.now',return_value=NOW);self.clock.start();self.addCleanup(self.clock.stop)
    def work(self,identity,**changes):
        values={'title_zh':f'当季作品 {identity}','title_jp':'Original','season':'2026-10-01','status_type':'TV','tags':'日常',
            'nsfw':False,'discovery_regions':'|日本|','discovery_metadata_version':1,'source_release':'2026-10-01',
            'score':0,'rating_count':0,'cover_url':'https://media.example.test/a.webp'}
        values.update(changes);return RecommendationAnime.objects.create(bangumi_id=identity,**values)
    def publish(self,groups,at=NOW):return publish_calendar(snapshot_body(calendar(groups),'a'*64,at))
    def get(self,**params):return self.client.get('/api/season/',params)

    def test_anonymous_reads_are_local_and_do_not_enforce_votes_or_recommendation_admission(self):
        obj=self.work(100,recommendation_eligible=False,public_source_tags='日常')
        self.work(101,nsfw=None);self.work(102,nsfw=True);self.work(103,discovery_regions='|中国大陆|')
        self.work(104,season='2026',source_release='2026');self.work(105,discovery_excluded=True)
        self.client.credentials(HTTP_AUTHORIZATION='Bearer expired')
        with patch('requests.get',side_effect=AssertionError('Public GET must not fetch')),CaptureQueriesContext(connection) as queries:
            response=self.get()
        self.assertEqual(response.status_code,200);self.assertEqual([r['bangumi_id'] for r in response.data['results']],[100])
        self.assertFalse(response.data['results'][0]['can_explore']);self.assertFalse(candidate_catalog({}).filter(pk=obj.pk).exists())
        sql='\n'.join(q['sql'].lower() for q in queries)
        for forbidden in ('auth_user','anime_useranimerecord','insert into','update ','delete from'):
            self.assertNotIn(forbidden,sql)
        self.assertIn('no-store',response['Cache-Control']);self.assertEqual(response.data['calendar']['status'],'missing')

    def test_signed_pages_detect_changed_visible_fields_without_updating_timestamp(self):
        for i in range(100,128):self.work(i)
        first=self.get().data;self.assertEqual(len(first['results']),24)
        second=self.get(page=2,snapshot=first['snapshot']);self.assertEqual(len(second.data['results']),4)
        self.assertEqual(second.data['snapshot'],first['snapshot'])
        self.assertEqual(self.get(page=2).status_code,400)
        RecommendationAnime.objects.filter(bangumi_id=100).update(title_zh='改名')
        self.assertEqual(self.get(page=2,snapshot=first['snapshot']).status_code,409)
        self.assertEqual(self.get(year=2027,page=2,snapshot=first['snapshot']).status_code,409)

    def test_weekdays_are_reference_only_and_cross_season_is_not_asserted_as_confirmed(self):
        self.work(100);self.work(101,season='2026-04',source_release='2026-04')
        self.work(102,season='2027-01',source_release='2027-01')
        self.publish({1:[100,101,102]})
        response=self.get(view='week',day=1)
        self.assertEqual([r['bangumi_id'] for r in response.data['results']],[101,100])
        self.assertTrue(all(r['broadcast_time'] is None and r['broadcast_time_zone'] is None for r in response.data['results']))
        seasonal=self.get().data
        self.assertEqual(seasonal['reference_count'],1);self.assertFalse(seasonal['reference_confirmed_ongoing'])
        future=self.get(year=2027,quarter=1,view='week',day=1).data
        self.assertFalse(future['calendar']['available_for_selection']);self.assertEqual(future['results'],[])
        self.assertEqual(len(self.get(year=2027,quarter=1).data['results']),1)

    def test_stale_source_is_retained_but_never_presented_as_current_week(self):
        self.work(100);self.publish({1:[100]},at=NOW-timedelta(days=4))
        response=self.get(view='week',day=1).data
        self.assertEqual(response['calendar']['status'],'stale');self.assertEqual(response['results'],[])
        self.assertEqual(SeasonCalendarSnapshot.objects.count(),1)
        self.assertEqual(len(self.get().data['results']),1)

    def test_direct_catalog_and_source_changes_requalify_the_week(self):
        obj=self.work(100);self.publish({1:[100]});first=self.get(view='week',day=1).data
        RecommendationAnime.objects.filter(pk=obj.pk).update(nsfw=True)
        self.assertEqual(self.get(view='week',day=1).data['results'],[])
        self.assertEqual(self.get(view='week',day=1,page=2,snapshot=first['snapshot']).status_code,409)
        SeasonCalendarSnapshot.objects.update(entries=[{'bangumi_id':100,'weekday':2}])
        self.assertEqual(self.get().status_code,503)

    def test_query_precision_and_type_boundaries(self):
        self.work(100);self.work(101,status_type='剧场版')
        self.assertEqual(self.get(type='剧场版').data['count'],1)
        for params in ({'quarter':'2'},{'year':'202'},{'day':'8'},{'view':'week','type':'OVA'},{'sort':'score'},{'owner_id':'1'}):
            self.assertEqual(self.get(**params).status_code,400)
        self.assertEqual(self.client.post('/api/season/',{}).status_code,405)
