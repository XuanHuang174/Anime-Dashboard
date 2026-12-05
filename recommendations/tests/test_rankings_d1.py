from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timedelta,timezone as utc
import copy,hashlib,io,json,time
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
import zipfile
from django.conf import settings
from django.core.management import call_command,CommandError
from django.core.cache import cache
from django.core import signing
from django.db import connection,connections
from django.test import TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from recommendations.models import RecommendationAnime
from recommendations.ranking_models import RankingSnapshot,RankingState
from recommendations.ranking_sources import build_snapshot,publish_snapshot,catalog_fingerprint
from recommendations.catalog_refresh import digest

NOW=datetime(2026,12,5,12,tzinfo=utc.utc)


class RankingFixture:
    def setUp(self):
        # Isolate synthetic request budgets across API suites; never change
        # production throttle rates or clear an external/shared cache.
        self.assertEqual(settings.CACHES['default']['BACKEND'],'django.core.cache.backends.locmem.LocMemCache')
        cache.clear();self.addCleanup(cache.clear)
        clock=patch('django.utils.timezone.now',return_value=NOW);clock.start();self.addCleanup(clock.stop)
        self.folder=Path(settings.BASE_DIR)/'.tools/d1-tests'/uuid4().hex;self.folder.mkdir(parents=True)
        self.files=[];self.raw=[]
        self.addCleanup(self.clean_files)

    def clean_files(self):
        # Remove only explicitly tracked disposable files, never directories.
        for path in self.files:path.unlink(missing_ok=True)

    def path(self,name):
        path=self.folder/name;self.files.append(path);return path

    def work(self,identity,score=8,votes=1000,collection=5000,**changes):
        values={'title_zh':f'D1 作品 {identity}','title_jp':f'Original {identity}','score':score,'rating_count':votes,
            'collection_count':collection,'season':'2020-04','source_release':'2020-04-03','status_type':'TV','nsfw':False,
            'tags':'日常,音乐','discovery_regions':'|日本|','discovery_metadata_version':1,'recommendation_eligible':False}
        values.update(changes)
        row=RecommendationAnime.objects.create(bangumi_id=identity,**values)
        self.raw.append({'id':identity,'type':2,'score':score,'rating':{'total':votes},
            'favorite':{'wish':collection,'done':0,'doing':0,'on_hold':0,'dropped':0}})
        return row

    def archive(self,raw=None):
        path=self.path('dump-2026-12-01.210431Z.zip')
        with zipfile.ZipFile(path,'w',zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('subject.jsonlines','\n'.join(json.dumps(r) for r in (self.raw if raw is None else raw)))
        return path,hashlib.sha256(path.read_bytes()).hexdigest()

    def publish(self):
        path,sha=self.archive();body=build_snapshot(path,sha,NOW);publish_snapshot(body);return body


class RankingSourceTests(RankingFixture,TransactionTestCase):
    def test_metric_pairs_must_match_one_observation_missing_is_not_zero(self):
        self.work(1);self.work(2,votes=None,collection=None);self.work(3)
        self.raw[2]['score']=9
        body=self.publish();rows={r['id']:r for r in body['entries']}
        self.assertEqual(rows[1]['rating_status'],'verified')
        self.assertEqual(rows[2]['rating_status'],'missing');self.assertIsNone(rows[2]['votes'])
        self.assertEqual(rows[3]['rating_status'],'unverified');self.assertIsNone(rows[3]['score'])
        self.assertEqual(rows[3]['collection_status'],'verified')

    def test_preview_and_apply_are_pinned_target_bound_and_idempotent(self):
        self.work(1);archive,sha=self.archive();plan=self.path('plan.json');receipt=self.path('receipt.json');replay=self.path('replay.json')
        args={'archive':archive,'sha256':sha,'computed_at':NOW.isoformat(),'stdout':io.StringIO()}
        before=list(RecommendationAnime.objects.values())
        call_command('publish_rankings',plan=plan,**args);self.assertFalse(RankingState.objects.exists())
        fp=json.loads(plan.read_text(encoding='utf-8'))['fingerprint']
        with patch('recommendations.management.commands.publish_rankings.target_id',return_value='other-target'):
            with self.assertRaises(CommandError):call_command('publish_rankings',apply_plan=plan,expected_plan=fp,receipt=receipt,**args)
        with self.assertRaises(CommandError):call_command('publish_rankings',apply_plan=plan,expected_plan='wrong',receipt=receipt,**args)
        call_command('publish_rankings',apply_plan=plan,expected_plan=fp,receipt=receipt,**args)
        call_command('publish_rankings',apply_plan=plan,expected_plan=fp,receipt=replay,**args)
        self.assertFalse(json.loads(replay.read_text())['changed'])
        self.assertEqual(list(RecommendationAnime.objects.values()),before)
        self.assertEqual(RankingState.objects.get(pk=1).revision,1)

    def test_plan_and_source_mutation_stop_without_replacing_previous_snapshot(self):
        self.work(1);body=self.publish();previous=RankingState.objects.get(pk=1).current_id
        forged=copy.deepcopy(body);forged['entries'][0]['score']=10
        with self.assertRaises(ValueError):publish_snapshot(forged)
        changed=copy.deepcopy(body);changed['computed_at']=(NOW-timedelta(hours=1)).isoformat();changed['id']=digest({k:v for k,v in changed.items() if k!='id'})
        with self.assertRaises(ValueError):publish_snapshot(changed)
        RecommendationAnime.objects.filter(bangumi_id=1).update(score=9)
        with self.assertRaises(ValueError):publish_snapshot(body)
        self.assertEqual(RankingState.objects.get(pk=1).current_id,previous)

    def test_duplicate_source_identity_and_wrong_checksum_are_rejected(self):
        self.work(1);path,sha=self.archive(self.raw*2)
        with self.assertRaises(ValueError):build_snapshot(path,sha,NOW)
        with self.assertRaises(ValueError):build_snapshot(path,'a'*64,NOW)

    def test_concurrent_replay_has_one_pointer_update(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL concurrency')
        self.work(1);path,sha=self.archive();body=build_snapshot(path,sha,NOW)
        def run(_):
            try:return publish_snapshot(body)
            finally:connections['default'].close()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,range(2)))
        self.assertEqual(sum(r['changed'] for r in results),1)
        self.assertEqual(RankingSnapshot.objects.count(),1)


class RankingAPITests(RankingFixture,APITransactionTestCase):
    def get(self,path='',**params):return self.client.get('/api/rankings/'+path,params)

    def test_top_100_and_stats_use_full_cohort_not_current_page(self):
        for i in range(1,126):self.work(i)
        self.publish();response=self.get();self.assertEqual(response.status_code,200,response.data)
        first=response.data;self.assertEqual((first['matching_count'],first['eligible_count'],first['count']),(125,125,100))
        self.assertEqual(self.get(**first['options']).status_code,200)
        self.assertEqual([r['rank'] for r in first['results']],list(range(1,21)))
        last=self.get(page=5,context=first['context']).data
        self.assertEqual([r['rank'] for r in last['results']],list(range(81,101)))
        self.assertEqual(self.get(page=6,context=first['context']).status_code,400)
        stats=self.get('stats/',sample='eligible',context=first['context'])
        self.assertEqual(stats.status_code,200,stats.data)
        self.assertEqual(stats.data['context'],first['context']);self.assertEqual(stats.data['statistics']['sample_count'],125)
        self.assertEqual(self.get('explore/',sample='eligible',context=first['context']).data['count'],125)

    def test_raw_scores_merit_ties_follow_and_thresholds_have_distinct_meanings(self):
        self.work(1,score=9.5,votes=100,collection=0)
        self.work(2,score=9,votes=10000,collection=100)
        self.work(3,score=9,votes=1000,collection=500)
        self.work(4,score=0,votes=0,collection=600)
        self.publish()
        ids=lambda **p:[r['bangumi_id'] for r in self.get(**p).data['results']]
        self.assertEqual(ids(board='score'),[1,2,3]);self.assertEqual(ids(board='merit'),[2,3,1])
        self.assertEqual(ids(board='score',min_votes=1000),[2,3]);self.assertEqual(ids(board='follow'),[4,3,2,1])
        row=self.get().data['results'][0];self.assertEqual(row['score'],9);self.assertFalse(row['can_explore'])
        self.assertNotIn('discovery_merit',row);self.assertFalse(self.get().data['policy']['official_rank'])

    def test_shared_filters_apply_before_ranking_and_do_not_guess_missing_regions(self):
        self.work(1,source_release='2025-10',season='2025-10')
        self.work(2,source_release='2025-11',season='2025-10',tags='奇幻')
        self.work(3,discovery_regions='');self.work(4,nsfw=True);self.work(5,discovery_excluded=True)
        self.work(6,source_release='2027-01',season='2027-01')
        self.publish()
        self.assertEqual(self.get(year=2025,quarter=10,tag='奇幻').data['count'],1)
        self.assertEqual(self.get(region='unknown').data['results'][0]['bangumi_id'],3)
        self.assertEqual(self.get(region='any').data['count'],3)
        future=self.get('explore/',release='all',year=2027).data
        self.assertEqual(future['count'],1);self.assertEqual(future['eligible_count'],0)

    def test_distribution_bins_unknowns_overlap_and_drill_match_exactly(self):
        self.work(1,score=10);self.work(2,score=9);self.work(3,score=0,votes=0)
        self.work(4,votes=None);self.work(5,source_release='',season='',tags='')
        self.raw[4]['score']=9
        self.publish();stats=self.get('stats/',release='all').data['statistics']
        bins={r['key']:r['count'] for r in stats['scores']}
        self.assertEqual((bins['9-10'],bins['unrated'],bins['missing'],bins['unverified']),(2,1,1,1))
        self.assertEqual(sum(bins.values()),5);self.assertEqual(stats['year_unknown'],1)
        self.assertGreater(sum(t['count'] for t in stats['topics']),stats['sample_count'])
        self.assertTrue(stats['topics_overlap']);self.assertEqual(stats['topics_unknown'],1)
        context=self.get('stats/',score_band='9-10',release='all').data['context']
        detail=self.get('explore/',score_band='9-10',release='all',context=context).data
        self.assertEqual(detail['count'],2)

    def test_get_is_anonymous_local_readonly_without_private_queries_or_snapshot_writes(self):
        self.work(1);self.publish();self.client.credentials(HTTP_AUTHORIZATION='Bearer invalid')
        with patch('requests.get',side_effect=AssertionError('No upstream GET')),CaptureQueriesContext(connection) as queries:
            response=self.get('stats/')
        self.assertEqual(response.status_code,200,response.data);self.assertIn('no-store',response['Cache-Control'])
        sql='\n'.join(q['sql'].lower() for q in queries)
        for forbidden in ('auth_user','anime_useranimerecord','insert into','update ','delete from'):self.assertNotIn(forbidden,sql)
        self.assertNotIn('owner_id',response.data);self.assertEqual(self.client.post('/api/rankings/',{}).status_code,405)

    def test_snapshots_expire_and_bind_date_filters_and_publication_without_renewal(self):
        self.work(1);self.publish();first=self.get().data
        self.assertEqual(self.get(context=first['context']).data['context'],first['context'])
        self.assertEqual(self.get(board='score',context=first['context']).status_code,409)
        known=signing.loads(first['context'],salt='public-rankings.d1.context')
        with patch('django.core.signing.TimestampSigner.timestamp',return_value=signing.b62_encode(int(time.time())-1000)):
            expired=signing.dumps(known,salt='public-rankings.d1.context')
        self.assertEqual(self.get(context=expired).status_code,409)
        with patch('django.utils.timezone.now',return_value=NOW+timedelta(days=1)):
            self.assertEqual(self.get(context=first['context']).status_code,409)
        self.assertEqual(self.get(page=2).status_code,400)

    def test_cosmetic_changes_are_live_but_scope_or_metric_changes_stop_serving(self):
        self.work(1);self.publish();first=self.get().data
        RecommendationAnime.objects.filter(bangumi_id=1).update(title_zh='新的公共标题')
        self.assertEqual(self.get().data['results'][0]['title'],'新的公共标题')
        RecommendationAnime.objects.filter(bangumi_id=1).update(nsfw=True)
        self.assertEqual(self.get(context=first['context']).status_code,409)
        self.assertEqual(self.get('stats/').status_code,503)
        self.assertEqual(RankingSnapshot.objects.count(),1)

    def test_concurrent_reclassification_and_tampering_fail_closed(self):
        self.work(1);self.publish()
        with patch('recommendations.ranking_views.catalog_fingerprint',side_effect=[catalog_fingerprint(),'different']):
            self.assertEqual(self.get('stats/').status_code,409)
        payload=RankingSnapshot.objects.get().payload;payload['coverage']['public_count']=0
        RankingSnapshot.objects.update(payload=payload)
        self.assertEqual(self.get().status_code,503)

    def test_missing_publication_and_invalid_controls_have_honest_errors(self):
        self.assertEqual(self.get().status_code,503)
        for args in ({'owner_id':'1'},{'board':'heat'},{'quarter':10},{'year':'202'},{'board':'follow','min_votes':100},
            {'min_votes':0},{'page':0},{'page':9999},{'type':'短片'},{'region':'title-guessed'}):self.assertEqual(self.get(**args).status_code,400)
        self.assertEqual(self.get('stats/',page=2).status_code,400)
        self.assertEqual(self.get(sample='all').status_code,400)
        self.assertEqual(self.get(release='all').status_code,400)

    def test_explicit_source_safety_downgrade_is_not_ranked_or_in_exploration(self):
        self.work(1);self.raw[0]['nsfw']=True;self.publish()
        self.assertEqual(self.get().data['count'],0)
        self.assertEqual(self.get('explore/',release='all').data['count'],0)
        self.assertEqual(self.get('stats/').data['statistics']['sample_count'],0)
        self.assertEqual(self.get().data['catalog_coverage']['source_safety_blocked'],1)
        self.assertFalse(RecommendationAnime.objects.get().nsfw)
