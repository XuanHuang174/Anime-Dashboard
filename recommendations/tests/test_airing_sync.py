import copy
from datetime import timedelta
import io
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from unittest import skipUnless
from unittest.mock import Mock, patch

from django.core.management import call_command, CommandError
from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase
from django.utils import timezone
import requests

from recommendations.airing_models import AiringSnapshot, AiringState, AiringSyncState
from recommendations.airing_sync import (Synchronizer, DurableClient, YieldPhase, LeaseLost,
    NeedsReview, check_automatic_publication, latest_slot, collection_window, baseline_usable)
from recommendations.airing_sync_storage import ArtifactStore
from recommendations.management.commands.refresh_catalog_archive import target_id
from recommendations.models import RecommendationAnime
from recommendations.tests.test_airing_f1 import NOW, bundle, catalog, build, rehash


class MemoryStore(ArtifactStore):
    def __init__(self):
        self.data = {}

    def put(self,key,raw):
        self.checked_key(key)
        import hashlib
        self.data[key] = raw
        return {'key':key,'sha256':hashlib.sha256(raw).hexdigest()}

    def get(self,ref):
        import hashlib
        raw = self.data[ref['key']]
        if hashlib.sha256(raw).hexdigest() != ref['sha256']:
            raise ValueError('checksum mismatch')
        return raw

    def read_control(self,key):
        import hashlib
        raw = self.data.get(key)
        return (raw, hashlib.sha256(raw).hexdigest()) if raw is not None else (None,None)

    def write_control(self,key,value,etag):
        if self.read_control(key)[1] != etag:
            return None
        self.data[key] = json.dumps(value,sort_keys=True).encode()
        return self.read_control(key)[1]


class PolicyTests(SimpleTestCase):
    def test_slots_before_morning_and_year_boundary(self):
        from datetime import datetime
        before = datetime.fromisoformat('2027-01-01T08:16:00+08:00')
        self.assertEqual(latest_slot(before).isoformat(),'2026-12-31T20:17:00+08:00')
        self.assertEqual(latest_slot(before+timedelta(minutes=1)).hour,8)
        start,end = map(timezone.datetime.fromisoformat,collection_window(before))
        self.assertEqual(end-start,timedelta(days=35))
        self.assertLess(start,before)
        self.assertGreater(end,before+timedelta(days=21))

    def test_old_or_rolling_baseline_requires_full_collection(self):
        source = bundle()
        self.assertTrue(baseline_usable(source,source['window'],NOW+timedelta(hours=12)))
        self.assertFalse(baseline_usable(source,source['window'],NOW+timedelta(days=3)))
        self.assertFalse(baseline_usable(source,collection_window(NOW),NOW+timedelta(hours=1)))

    def test_equivalent_timezone_windows_keep_incremental_baseline(self):
        from zoneinfo import ZoneInfo
        from recommendations.airing_sources import stamp
        source = bundle()
        japanese = [stamp(v).astimezone(ZoneInfo('Asia/Tokyo')).isoformat() for v in source['window']]
        self.assertTrue(baseline_usable(source,japanese,NOW+timedelta(hours=12)))

    def test_publication_rejects_channel_identity_and_large_gaps(self):
        schedule = build()
        check_automatic_publication(None,schedule)
        changed = copy.deepcopy(schedule)
        changed['report']['unavailable_policy_channels'] = ['19']
        with self.assertRaisesRegex(NeedsReview,'channel_policy'):
            check_automatic_publication(schedule,changed)
        changed = copy.deepcopy(schedule)
        changed['events'][0]['episode'] += 1
        with self.assertRaisesRegex(NeedsReview,'identity'):
            check_automatic_publication(schedule,changed)
        old = copy.deepcopy(schedule)
        for n in range(20):
            row = dict(old['events'][0],key=f'extra:{n}')
            old['events'].append(row)
            old['canonical'].append(row['key'])
        with self.assertRaisesRegex(NeedsReview,'large_unobserved'):
            check_automatic_publication(old,schedule)

    def test_successful_raw_request_replays_without_network(self):
        store, job, save = MemoryStore(), {'id':'test','requests':{}}, Mock()
        client = DurableClient(job,store,save,time.monotonic()+180)
        def fetched(*args):
            client.receipts.append({'url':args[0],'sha256':'fixed'})
            return b'public-source'
        with patch('recommendations.airing_sources.SourceClient.get',side_effect=fetched) as upstream:
            self.assertEqual(client.get('https://cal.syoboi.jp/db.php',{'Command':'test'}),b'public-source')
            resumed = DurableClient(copy.deepcopy(job),store,save,time.monotonic()+180)
            self.assertEqual(resumed.get('https://cal.syoboi.jp/db.php',{'Command':'test'}),b'public-source')
            self.assertEqual(upstream.call_count,1)
            self.assertEqual(resumed.receipts,client.receipts)
            self.assertEqual(save.call_count,1)
        client.session.close(); resumed.session.close()

    def test_budget_yields_before_new_request_and_never_guesses_success(self):
        with patch('recommendations.airing_sources.SourceClient.get') as upstream:
            client = DurableClient({'id':'test','requests':{}},MemoryStore(),Mock(),time.monotonic()+2)
            with self.assertRaises(YieldPhase):
                client.get('https://cal.syoboi.jp/db.php')
            upstream.assert_not_called()
            client.session.close()

    def test_corrupt_or_out_of_prefix_storage_rejected(self):
        for key in ('media/private.json','airing-sync/v1/../secret'):
            with self.assertRaises(ValueError): ArtifactStore.checked_key(key)
        store = MemoryStore()
        ref = store.put('airing-sync/v1/test.json',b'ok')
        store.data[ref['key']] = b'corrupt'
        with self.assertRaises(ValueError): store.get(ref)

    def test_api_auth_before_initialization_and_preview_guard(self):
        from api.airing_sync import handler, initialize
        fake = Mock(headers={})
        with patch.dict(os.environ,{'CRON_SECRET':'x'*32},clear=False),patch('api.airing_sync.initialize') as setup:
            handler.do_POST(fake)
            setup.assert_not_called()
            fake.respond.assert_called_once_with(401,{'error':'unauthorized'})
        with patch.dict(os.environ,{'VERCEL_ENV':'preview'},clear=False):
            with self.assertRaisesRegex(ValueError,'production'): initialize()
        fake = Mock(headers={'Authorization':'Bearer '+'x'*32})
        with patch.dict(os.environ,{'CRON_SECRET':'x'*32,'AIRING_SYNC_ENABLED':'0'}),patch('api.airing_sync.initialize') as setup:
            handler.do_POST(fake)
            setup.assert_not_called()
            fake.respond.assert_called_once_with(200,{'action':'disabled'})

    def test_vercel_uses_new_schedules_bounded_function_and_protected_post(self):
        from pathlib import Path
        from django.conf import settings
        config = json.loads((Path(settings.BASE_DIR)/'vercel.json').read_text())
        self.assertNotIn('crons',config)
        heartbeat = config['schedules']['airing-sync-heartbeat']
        self.assertEqual(heartbeat['jitter'],15)
        self.assertEqual(heartbeat['requestMethod'],'POST')
        self.assertEqual(heartbeat['schedule'],'17 */4 * * *')
        self.assertEqual(heartbeat['timezone'],'Asia/Shanghai')
        self.assertEqual(config['functions']['api/airing_sync.py']['maxDuration'],300)

    def test_api_cached_get_and_idle_post_never_initialize_django(self):
        from api.airing_sync import handler
        from recommendations.airing_sync_gate import WakeupGate, utcnow
        store = MemoryStore()
        now = utcnow()
        gate = WakeupGate(store,'a'*64,now=now)
        self.assertTrue(gate.acquire())
        gate.finish({'status':'success','last_slot':latest_slot(now).isoformat(),
                     'observed_at':now.isoformat()})
        fake = Mock(headers={'Authorization':'Bearer '+'x'*32},path='/api/airing_sync')
        with patch.dict(os.environ,{'CRON_SECRET':'x'*32,'AIRING_SYNC_ENABLED':'1','AIRING_SYNC_EXPECTED_TARGET':'a'*64}), \
             patch('recommendations.airing_sync_runtime.configured_store',return_value=store), \
             patch('api.airing_sync.initialize') as setup:
            handler.do_POST(fake)
            result = fake.respond.call_args.args[1]
            self.assertEqual(result['action'],'skipped')
            self.assertFalse(result['database_accessed'])
            handler.do_GET(fake)
            self.assertEqual(fake.respond.call_args.args[0],200)
            self.assertTrue(fake.respond.call_args.args[1]['ready'])
            setup.assert_not_called()


class WorkerTests(TransactionTestCase):
    def setUp(self):
        self.store = MemoryStore()
        row = catalog()[0]
        RecommendationAnime.objects.create(**row,score=8.5,rating_count=500,
            collection_count=1000,season='2026-10',tags='|日常|',status_type='TV')
        self.clock = patch('django.utils.timezone.now',return_value=NOW)
        self.clock.start(); self.addCleanup(self.clock.stop)

    def worker(self):
        return Synchronizer(self.store,expected_target=target_id(),channels={'19':'TOKYO MX'})

    def captured(self,*args,**kwargs):
        source = bundle()
        source['observed_at'] = kwargs['observed_at'].isoformat()
        source['window'] = [value.isoformat() for value in args]
        return rehash(source)

    def tick(self):
        with patch('recommendations.airing_sync.collect',side_effect=self.captured):
            return self.worker().tick()

    def test_full_pipeline_preserves_catalog_and_updates_same_slot_only_once(self):
        self.assertEqual(self.tick()['phase'],'prepare')
        self.assertEqual(self.tick()['phase'],'publish')
        with patch('anime.airing_calendar.sync_all') as global_sync:
            self.assertEqual(self.tick()['phase'],'reconcile')
            global_sync.assert_not_called()
        state = AiringSyncState.objects.get()
        self.assertEqual(state.last_observed_at,NOW)
        self.assertEqual(AiringState.objects.get().revision,1)
        self.assertEqual(self.tick()['status'],'success')
        with patch('recommendations.airing_sync.collect') as download:
            self.assertEqual(self.worker().tick()['action'],'skipped')
            download.assert_not_called()
        self.assertEqual(RecommendationAnime.objects.count(),1)
        self.assertEqual(RecommendationAnime.objects.get().score,8.5)

    def test_fenced_lease_blocks_overlap_and_stale_checkpoint(self):
        first, second = self.worker(), self.worker()
        first.job = first.claim(NOW)
        self.assertIsNone(second.claim(NOW))
        AiringSyncState.objects.update(lease_until=NOW-timedelta(seconds=1))
        self.assertIsNotNone(second.claim(NOW))
        with self.assertRaises(LeaseLost): first.checkpoint()

    def test_repeated_process_kills_do_not_restart_forever(self):
        for _ in range(3):
            self.assertIsNotNone(self.worker().claim(NOW))
            AiringSyncState.objects.update(lease_until=NOW-timedelta(seconds=1))
        self.assertIsNone(self.worker().claim(NOW))
        self.assertEqual(AiringSyncState.objects.get().error_code,'repeated_phase_interruption')

    def test_429_honors_retry_after_without_changing_success_time(self):
        response = requests.Response(); response.status_code=429
        response.headers['Retry-After'] = '7200'
        with patch('recommendations.airing_sync.collect',side_effect=requests.HTTPError(response=response)):
            result = self.worker().tick()
        self.assertEqual(result['action'],'retry')
        state = AiringSyncState.objects.get()
        self.assertEqual(state.retry_at,NOW+timedelta(hours=2))
        self.assertIsNone(state.last_success_at)
        self.assertFalse(AiringSnapshot.objects.exists())
        self.assertEqual(self.tick()['action'],'skipped')

    def test_three_failures_pause_and_safe_status_does_not_expose_exception(self):
        for _ in range(3):
            AiringSyncState.objects.update(retry_at=None)
            with patch('recommendations.airing_sync.collect',side_effect=RuntimeError('SECRET-URL')):
                result = self.worker().tick()
        self.assertEqual(result['action'],'needs_review')
        self.assertNotIn('SECRET',json.dumps(result))
        self.assertEqual(self.tick()['action'],'skipped')

    def test_catalog_change_reprepares_without_publishing_old_plan(self):
        self.tick(); self.tick()
        RecommendationAnime.objects.update(title_zh='新标题')
        self.assertEqual(self.tick()['phase'],'prepare')
        self.assertFalse(AiringSnapshot.objects.exists())
        self.assertEqual(self.tick()['phase'],'publish')
        self.assertEqual(self.tick()['phase'],'reconcile')

    def test_artifact_corruption_stops_publication(self):
        self.tick(); self.tick()
        state = AiringSyncState.objects.get()
        self.store.data[state.checkpoint['plan']['key']] = b'{}'
        self.assertEqual(self.tick()['action'],'retry')
        self.assertFalse(AiringSnapshot.objects.exists())

    def test_unusable_source_does_not_replace_existing_snapshot(self):
        self.tick(); self.tick(); self.tick(); self.tick()
        old = AiringState.objects.get().current_id
        AiringSyncState.objects.update(last_slot=None)
        self.tick()
        with patch('recommendations.airing_sync.check_automatic_publication',side_effect=NeedsReview('no_future_episodes')):
            result = self.tick()
        self.assertEqual(result['status'],'needs_review')
        self.assertEqual(AiringState.objects.get().current_id,old)

    def test_target_mismatch_has_no_side_effects(self):
        with self.assertRaises(ValueError): Synchronizer(self.store,expected_target='wrong')
        self.assertFalse(AiringSyncState.objects.exists())

    def test_stale_baseline_is_not_loaded_from_expiring_storage(self):
        AiringSyncState.objects.create(last_bundle={'key':'expired'},last_observed_at=NOW-timedelta(days=30))
        self.tick()
        self.assertEqual(AiringSyncState.objects.get().checkpoint['previous'],{})

    def test_reconciliation_failure_retries_without_republishing(self):
        from django.contrib.auth import get_user_model
        from anime.airing_calendar import Subscription
        user = get_user_model().objects.create_user(username='synthetic-airing-sync')
        Subscription.objects.create(user=user,state='active',scope='watching')
        self.tick(); self.tick(); self.tick()
        with patch('anime.airing_calendar.sync_owner',side_effect=RuntimeError('private-detail')):
            result = self.tick()
        self.assertEqual(result['action'],'retry')
        self.assertEqual(AiringState.objects.get().revision,1)
        AiringSyncState.objects.update(retry_at=None)
        with patch('anime.airing_calendar.sync_owner') as reconcile:
            self.assertEqual(self.tick()['status'],'success')
            reconcile.assert_called_once_with(user.pk)
        self.assertEqual(AiringState.objects.get().revision,1)

    @skipUnless(connection.vendor == 'postgresql','PostgreSQL row locks required')
    def test_parallel_heartbeats_claim_only_one_lease(self):
        from django.db import close_old_connections
        AiringSyncState.objects.create(pk=1)
        def claim():
            close_old_connections()
            try:
                return self.worker().claim(NOW) is not None
            finally:
                connection.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            claimed = list(pool.map(lambda _:claim(),range(2)))
        self.assertEqual(sorted(claimed),[False,True])

    def test_default_cli_status_is_read_only(self):
        self.tick()
        before = AiringSyncState.objects.get().checkpoint
        output = io.StringIO()
        call_command('run_airing_sync',stdout=output)
        self.assertEqual(json.loads(output.getvalue())['target'],target_id())
        self.assertEqual(AiringSyncState.objects.get().checkpoint,before)
        with self.assertRaises(CommandError): call_command('run_airing_sync',reset=True,stdout=io.StringIO())

    def test_drained_pipeline_completes_in_one_invocation_and_is_idempotent(self):
        with patch('recommendations.airing_sync.collect',side_effect=self.captured):
            result = self.worker().tick(drain=True)
        self.assertEqual(result['status'],'success')
        self.assertIsNone(result['phase'])
        self.assertEqual(AiringState.objects.get().revision,1)
        self.assertEqual(self.worker().tick(drain=True)['action'],'skipped')

    def test_shared_deadline_yields_then_resumes_saved_phase(self):
        # Collection used most of this invocation; do not begin another phase.
        clock = [0]
        def slow_collect(*args,**kwargs):
            result = self.captured(*args,**kwargs)
            clock[0] = 170
            return result
        with patch('recommendations.airing_sync.collect',side_effect=slow_collect), \
             patch('recommendations.airing_sync.time.monotonic',side_effect=lambda:clock[0]):
            result = self.worker().tick(drain=True)
        self.assertEqual(result['action'],'checkpointed')
        self.assertEqual(result['phase'],'prepare')
        with patch('recommendations.airing_sync.collect') as upstream:
            self.assertEqual(self.worker().tick(drain=True)['status'],'success')
            upstream.assert_not_called()

    def test_runtime_idle_wakeups_use_zero_database_queries(self):
        from recommendations.airing_sync_runtime import run_configured_tick
        target = target_id()
        at = NOW+timedelta(minutes=18)  # Just after the evening slot.
        with patch.dict(os.environ,{'AIRING_SYNC_ENABLED':'1','AIRING_SYNC_EXPECTED_TARGET':target}), \
             patch('recommendations.airing_sync_runtime.configured_store',return_value=self.store), \
             patch('recommendations.airing_sync_gate.utcnow',return_value=at), \
             patch('django.utils.timezone.now',return_value=at), \
             patch('recommendations.airing_sync.Synchronizer',side_effect=lambda *args,**kwargs:self.worker()), \
             patch('recommendations.airing_sync.collect',side_effect=self.captured):
            first = run_configured_tick()
            self.assertEqual(first['status'],'success')
            setup = Mock()
            for hours in (1,4,8):
                with patch('recommendations.airing_sync_gate.utcnow',return_value=at+timedelta(hours=hours)), self.assertNumQueries(0):
                    result = run_configured_tick(initialize=setup)
                self.assertFalse(result['database_accessed'])
            setup.assert_not_called()

    def test_drained_reconcile_failure_resumes_without_second_publication(self):
        from django.contrib.auth import get_user_model
        from anime.airing_calendar import Subscription
        user = get_user_model().objects.create_user(username='drained-sync')
        Subscription.objects.create(user=user,state='active',scope='watching')
        with patch('recommendations.airing_sync.collect',side_effect=self.captured), \
             patch('anime.airing_calendar.sync_owner',side_effect=RuntimeError('private-detail')):
            result = self.worker().tick(drain=True)
        self.assertEqual(result['phase'],'reconcile')
        self.assertEqual(result['action'],'retry')
        AiringSyncState.objects.update(retry_at=None)
        with patch('anime.airing_calendar.sync_owner') as sync:
            self.assertEqual(self.worker().tick(drain=True)['status'],'success')
            sync.assert_called_once_with(user.pk)
        self.assertEqual(AiringState.objects.get().revision,1)


class WakeupGateTests(SimpleTestCase):
    def setUp(self):
        from recommendations.airing_sync_gate import WakeupGate
        self.store = MemoryStore()
        self.gate = WakeupGate(self.store,'a'*64,now=NOW)

    def test_concurrent_start_and_stale_finisher_cannot_overwrite_new_marker(self):
        from recommendations.airing_sync_gate import WakeupGate
        self.assertTrue(self.gate.acquire())
        other = WakeupGate(self.store,'a'*64,now=NOW)
        self.assertFalse(other.acquire())
        newer = WakeupGate(self.store,'a'*64,now=NOW+timedelta(minutes=8))
        self.assertTrue(newer.acquire())
        with patch('recommendations.airing_sync_gate.utcnow',return_value=NOW):
            self.assertFalse(self.gate.finish({'status':'success','last_slot':latest_slot(NOW).isoformat()}))

    def test_success_sleeps_until_next_slot_and_midnight_is_not_new_observation(self):
        from recommendations.airing_sync_gate import WakeupGate
        self.assertTrue(self.gate.acquire())
        with patch('recommendations.airing_sync_gate.utcnow',return_value=NOW):
            self.gate.finish({'status':'success','last_slot':latest_slot(NOW).isoformat()})
        # NOW is 20:00 Shanghai, before the next 20:17 slot.
        self.assertFalse(WakeupGate(self.store,'a'*64,now=NOW+timedelta(minutes=10)).acquire())
        self.assertTrue(WakeupGate(self.store,'a'*64,now=NOW+timedelta(minutes=17)).acquire())

    def test_missing_and_corrupt_hints_are_repaired_without_trusting_them(self):
        self.store.data[self.gate.key] = b'not-json'
        self.assertTrue(self.gate.acquire())
        self.assertEqual(json.loads(self.store.data[self.gate.key])['summary']['status'],'running')

    def test_r2_outage_does_not_initialize_django_or_query_database(self):
        from recommendations.airing_sync_runtime import run_configured_tick
        setup = Mock()
        with patch.dict(os.environ,{'AIRING_SYNC_ENABLED':'1','AIRING_SYNC_EXPECTED_TARGET':'a'*64}), \
             patch('recommendations.airing_sync_runtime.configured_store',return_value=self.store), \
             patch.object(self.store,'read_control',side_effect=RuntimeError('unavailable')):
            with self.assertRaises(RuntimeError): run_configured_tick(initialize=setup)
        setup.assert_not_called()

    def test_storage_preconditions_and_bounded_control_reads(self):
        from botocore.exceptions import ClientError
        store = ArtifactStore.__new__(ArtifactStore)
        store.bucket,store.client = 'private-test',Mock()
        store.client.get_object.side_effect = ClientError({'Error':{'Code':'NoSuchKey'}},'GetObject')
        self.assertEqual(store.read_control(self.gate.key),(None,None))
        store.client.put_object.return_value = {'ETag':'new'}
        self.assertEqual(store.write_control(self.gate.key,{},None),'new')
        self.assertEqual(store.client.put_object.call_args.kwargs['IfNoneMatch'],'*')
        store.write_control(self.gate.key,{},'old')
        self.assertEqual(store.client.put_object.call_args.kwargs['IfMatch'],'old')
        store.client.put_object.side_effect = ClientError({'Error':{'Code':'PreconditionFailed'}},'PutObject')
        self.assertIsNone(store.write_control(self.gate.key,{},'old'))
