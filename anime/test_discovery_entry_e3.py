from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
from decimal import Decimal
from django.contrib.auth import get_user_model
from django.core.cache import caches
from django.db import connection, close_old_connections
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase,APIClient
from anime.models import UserAnimeRecord,WatchEvent,WatchRound,WatchPlan,DiscoveryEntryOperation
from recommendations.models import RecommendationAnime


class DiscoveryEntryTests(APITransactionTestCase):
    def setUp(self):
        caches['throttle'].clear();caches['default'].clear()
        self.user=get_user_model().objects.create_user('entry-owner')
        self.other=get_user_model().objects.create_user('entry-other')
        self.client.force_authenticate(self.user)
        for identity in range(1,6):
            RecommendationAnime.objects.create(bangumi_id=identity,title_zh=f'收录合成作品 {identity}',title_jp=f'Original {identity}',score=8,nsfw=False,season='2020-4',status_type='TV',tags='日常')

    def url(self,identity=1):return f'/api/discovery/{identity}/entry/'

    def read(self,identity=1):
        r=self.client.get(self.url(identity));self.assertEqual(r.status_code,200,r.data);return r.data

    def body(self,status='completed',identity=1,**extra):
        r=self.read(identity)['record']
        return {'operation_id':str(uuid4()),'expected_record_id':r['id'] if r else None,'expected_revision':r['watch_revision'] if r else 0,'expected_updated_at':r['updated_at'] if r else '', 'watch_status':status,**extra}

    def post(self,raw,identity=1,status=200):
        r=self.client.post(self.url(identity),raw,format='json');self.assertEqual(r.status_code,status,r.data);return r.data

    def test_read_is_owner_scoped_and_never_creates_or_binds(self):
        with CaptureQueriesContext(connection) as queries:data=self.read()
        self.assertIsNone(data['record'])
        for q in queries:self.assertFalse(q['sql'].lstrip().upper().startswith(('INSERT ','UPDATE ','DELETE ')))
        self.assertEqual(UserAnimeRecord.objects.count(),0)
        self.assertEqual(APIClient().get(self.url()).status_code,401)

    def test_four_states_create_a_current_baseline_without_fake_dates(self):
        for identity,status in enumerate(('plan','watching','completed','on_hold'),1):
            d=self.post(self.body(status,identity,personal_score='9.1' if status=='completed' else None),identity)
            self.assertEqual(d['record']['watch_status'],status)
        self.assertEqual(WatchEvent.objects.count(),0);self.assertEqual(WatchRound.objects.count(),0);self.assertEqual(WatchPlan.objects.count(),0)
        self.assertEqual(UserAnimeRecord.objects.filter(watch_status='completed').get().personal_score,Decimal('9.1'))

    def test_existing_record_preserves_notes_rating_metadata_and_has_no_actual_dates(self):
        d=self.post(self.body('watching',watched_eps=2,total_eps=12,personal_score='8.7'))
        record=UserAnimeRecord.objects.get(pk=d['record']['id']);record.review='保留长评';record.private_chinese_title='私人改名';record.save()
        self.post(self.body('completed'))
        record.refresh_from_db();self.assertEqual(record.review,'保留长评');self.assertEqual(record.private_chinese_title,'私人改名');self.assertEqual(str(record.personal_score),'8.7')
        self.assertEqual(record.watched_eps,2);self.assertEqual(record.total_eps,12)
        self.assertEqual(WatchEvent.objects.count(),1);self.assertEqual(WatchEvent.objects.get().occurred_on,'')
        self.assertEqual(WatchRound.objects.get().completed_on,'');self.assertEqual(WatchPlan.objects.count(),0)

    def test_same_uuid_retries_do_not_repeat_or_recreate_removed_records(self):
        body=self.body();first=self.post(body);replayed=self.post(body)
        self.assertTrue(replayed['replayed']);self.assertEqual(first['record']['id'],replayed['record']['id']);self.assertEqual(DiscoveryEntryOperation.objects.count(),1)
        UserAnimeRecord.objects.get(pk=first['record']['id']).delete();self.assertIsNone(self.post(body)['record']);self.assertEqual(UserAnimeRecord.objects.count(),0)
        self.post({**body,'watch_status':'watching'},status=409)

    def test_existing_or_changed_record_requires_fresh_version(self):
        before=self.body('watching');self.post(self.body('plan'));self.post(before,status=409)
        before=self.body();record=UserAnimeRecord.objects.get(user=self.user);record.personal_score='8.5';record.save(update_fields=['personal_score','updated_at']);self.post(before,status=409)
        before=self.body();record.watch_status='on_hold';record.save();self.post(before,status=409)

    def test_old_want_endpoint_keeps_existing_status_and_rejects_overrides(self):
        self.post(self.body('completed',personal_score='9.2'))
        response=self.client.post('/api/discovery/1/want/',{},format='json');self.assertEqual(response.status_code,200);self.assertEqual(response.data['watch_status'],'completed')
        self.assertEqual(self.client.post('/api/discovery/1/want/',{'watch_status':'plan'},format='json').status_code,400)

    def test_unchanged_confirm_does_not_invalidate_other_open_forms(self):
        first=self.post(self.body('completed',personal_score='9.2'))['record']
        current=self.post(self.body('completed',personal_score='9.2'))['record']
        self.assertEqual(current,first);self.assertEqual(WatchEvent.objects.count(),0)

    def test_foreign_record_and_hidden_or_unknown_catalog_fail_closed(self):
        self.client.force_authenticate(self.other);other=self.post(self.body())['record']['id'];self.client.force_authenticate(self.user)
        self.assertIsNone(self.read()['record']);self.post({**self.body(),'expected_record_id':other},status=409)
        row=RecommendationAnime.objects.get(bangumi_id=2);row.nsfw=True;row.save()
        self.assertEqual(self.client.get(self.url(2)).status_code,404);self.assertEqual(self.client.get(self.url(99)).status_code,404)

    def test_unknown_fields_invalid_values_and_progress_do_not_write(self):
        base=self.body()
        for extra in ({'review':'禁止'},{'watch_status':'bad'},{'watched_eps':True},{'watched_eps':-1},{'total_eps':10001},{'watched_eps':13,'total_eps':12},{'personal_score':'NaN'},{'personal_score':'9.11'},{'personal_score':8},{'expected_record_id':True}):self.post({**base,**extra},status=400)
        self.assertEqual(UserAnimeRecord.objects.count(),0);self.assertEqual(DiscoveryEntryOperation.objects.count(),0)

    def test_failed_transaction_rolls_back_new_record(self):
        from unittest.mock import patch
        with patch('recommendations.discovery_entry.DiscoveryEntryOperation.objects.create',side_effect=RuntimeError('synthetic failure')):
            with self.assertRaises(RuntimeError):self.client.post(self.url(),self.body(),format='json')
        self.assertEqual(UserAnimeRecord.objects.count(),0)

    def test_concurrent_same_operation_creates_one_baseline(self):
        if connection.vendor!='postgresql':self.skipTest('Requires PostgreSQL row locking')
        body=self.body()
        def run(_):
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(get_user_model().objects.get(pk=self.user.pk));r=client.post(self.url(),body,format='json');return r.status_code,r.data.get('replayed')
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:result=list(pool.map(run,range(2)))
        self.assertEqual(sorted(result),[(200,False),(200,True)]);self.assertEqual(UserAnimeRecord.objects.count(),1)
