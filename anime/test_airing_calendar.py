import copy
import hashlib
import io
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.db import connection, connections
from django.test.utils import CaptureQueriesContext
from django.test import override_settings
from django.core.management import call_command
from rest_framework.test import APITransactionTestCase

from recommendations.airing_models import AiringState, AiringSnapshot
from recommendations.tests import test_airing_f2 as f2
from recommendations.tests.test_airing_f1 import NOW,rehash
from anime import airing_calendar as cal
from anime.models import UserAnimeRecord,PlanCalendarSubscription
from anime.calendar_logging import redact_calendar_url

BASE='/api/airing/calendar/'


@override_settings(FRONTEND_URL='https://journal.example.test')
class EpisodeCalendarTests(APITransactionTestCase):
    publish=f2.AiringWorkspaceTests.publish

    def setUp(self):
        f2.AiringWorkspaceTests.setUp(self)
        self.client.force_authenticate(self.user)

    def preview(self,query=''):
        response=self.client.get(BASE+query)
        self.assertEqual(response.status_code,200,response.data)
        return response.data

    def send(self,action,data=None,**extra):
        d=data or self.preview()
        body={'action':action,'revision':d['revision'],'operation_id':str(uuid4()),**extra}
        if action in ('create','configure'):
            body.update(d['choice'],fingerprint=d['fingerprint'],acknowledged=True)
        return self.client.post(BASE,body,format='json'),body

    def create(self,query=''):
        r,_=self.send('create',self.preview(query));self.assertEqual(r.status_code,200,r.data)
        return r.data['feed_path']

    def text(self,path):
        r=self.client.get(path);self.assertEqual(r.status_code,200,getattr(r,'data',None))
        self.assertIn('no-store',r['Cache-Control']);self.assertEqual(r['Referrer-Policy'],'no-referrer')
        return r.content.decode().replace('\r\n ','')

    def test_preview_download_are_readonly_and_do_not_create_subscription(self):
        with CaptureQueriesContext(connection) as queries:
            d=self.preview();content=self.text(BASE+'download/?scope=watching&reminder=15')
        self.assertEqual(d['count'],1)
        self.assertFalse(cal.Subscription.objects.exists());self.assertFalse(cal.Event.objects.exists())
        self.assertFalse(any(re.match(r'\s*(INSERT|UPDATE|DELETE)',q['sql'],re.I) for q in queries))
        self.assertIn('BEGIN:VALARM',content);self.assertIn('TRIGGER:-PT15M',content)
        for secret in ('不能出现在','私人长评','计划备注','9.3','F2'):
            self.assertNotIn(secret,content)
        self.assertNotIn('VALUE=DATE',content)

    def test_opt_in_and_secret_only_once_no_plan_side_effects(self):
        path=self.create();token=path.split('/')[-1][:-4]
        sub=cal.Subscription.objects.get(user=self.user)
        self.assertEqual(sub.token_hash,hashlib.sha256(token.encode()).hexdigest())
        self.assertNotIn(token,str(self.preview()))
        content=self.text(path);self.assertIn('DTSTART:20261206T162500Z',content)
        self.assertNotIn('VALARM',content);self.assertIn('STATUS:CONFIRMED',content)
        self.plan.refresh_from_db();self.record.refresh_from_db()
        self.assertEqual(self.plan.planned_for,'2026-12-07');self.assertEqual(self.record.watch_status,'watching')
        self.assertFalse(PlanCalendarSubscription.objects.exists())

    def test_reminder_changes_and_pause_resume_keep_uid_and_increase_sequence(self):
        path=self.create('?scope=watching&reminder=15');a=self.text(path)
        uid=re.search('UID:(.*)',a)[1];seq=lambda t:int(re.search(r'SEQUENCE:(\d+)',t)[1])
        r,_=self.send('pause');self.assertEqual(r.status_code,200)
        paused=self.text(path);self.assertIn('STATUS:CANCELLED',paused);self.assertNotIn('VALARM',paused)
        self.assertNotIn(self.work.title_zh,paused);self.assertIn(uid,paused);self.assertGreater(seq(paused),seq(a))
        r,_=self.send('resume');self.assertEqual(r.status_code,200)
        resumed=self.text(path);self.assertIn('VALARM',resumed);self.assertIn(uid,resumed);self.assertGreater(seq(resumed),seq(paused))
        r,_=self.send('configure',self.preview('?scope=watching&reminder=-1'));self.assertEqual(r.status_code,200)
        self.assertNotIn('VALARM',self.text(path))

    def test_reschedule_source_reconciliation_same_uid_no_duplicate_channels(self):
        path=self.create();before=self.text(path)
        body=copy.deepcopy(self.body);body['events'][0].update(start='2026-12-06T17:25:00+00:00',end='2026-12-06T17:55:00+00:00')
        body['events'].append(body['events'][0]|{'pid':2,'key':'syoboi:2','channel_name':'AT-X'})
        self.publish(rehash(body));cal.sync_owner(self.user.pk)
        after=self.text(path);self.assertEqual(after.count('BEGIN:VEVENT'),1)
        self.assertEqual(re.search('UID:(.*)',before)[1],re.search('UID:(.*)',after)[1])
        self.assertIn('DTSTART:20261206T172500Z',after)

    def test_explicit_cancellation_sanitized_but_absence_is_only_tentative(self):
        path=self.create('?scope=watching&reminder=5')
        body=copy.deepcopy(self.body);body['events']=[];body['canonical']=[]
        self.publish(rehash(body));cal.sync_owner(self.user.pk)
        missing=self.text(path);self.assertIn('STATUS:TENTATIVE',missing);self.assertNotIn('VALARM',missing)
        body=copy.deepcopy(self.body);body['events'][0]['deleted']=True;body['canonical']=[]
        self.publish(rehash(body));cal.sync_owner(self.user.pk)
        cancelled=self.text(path);self.assertIn('STATUS:CANCELLED',cancelled)
        for value in ('测试 第二季','TOKYO MX','https://cal.syoboi.jp'):
            self.assertNotIn(value,cancelled)

    def test_stale_source_no_alarm_no_new_events_sequence_monotonic(self):
        path=self.create('?scope=watching&reminder=0');before=self.text(path)
        with patch('anime.airing_calendar.timezone.now',return_value=NOW+timedelta(days=2)):
            after=self.text(path);self.assertIn('STATUS:TENTATIVE',after);self.assertNotIn('VALARM',after)
            self.assertGreater(int(re.search(r'SEQUENCE:(\d+)',after)[1]),int(re.search(r'SEQUENCE:(\d+)',before)[1]))
            self.assertEqual(self.client.get(BASE+'download/').status_code,503)
        self.client.force_authenticate(self.other)
        with patch('anime.airing_calendar.timezone.now',return_value=NOW+timedelta(days=2)):
            r,_=self.send('create');self.assertEqual(r.status_code,503)

    def test_automatic_scope_removes_completed_and_restores_same_uid(self):
        path=self.create();before=self.text(path)
        self.record.watch_status='completed';self.record.save()
        cancelled=self.text(path);self.assertIn('STATUS:CANCELLED',cancelled);self.assertNotIn(self.work.title_zh,cancelled)
        self.record.watch_status='watching';self.record.save()
        after=self.text(path);self.assertIn('STATUS:CONFIRMED',after)
        self.assertEqual(re.search('UID:(.*)',before)[1],re.search('UID:(.*)',after)[1])

    def test_manual_selection_does_not_change_when_watch_status_changes(self):
        path=self.create('?scope=selected&ids=100&reminder=30')
        self.record.watch_status='completed';self.record.save()
        self.assertIn('STATUS:CONFIRMED',self.text(path))

    def test_failed_or_bulk_membership_reconciliation_fails_closed_until_refresh(self):
        path=self.create();UserAnimeRecord.objects.filter(pk=self.record.pk).update(watch_status='completed')
        r=self.client.get(path);self.assertEqual(r.status_code,503);self.assertNotIn('测试',str(r.data))
        self.assertTrue(self.preview()['needs_sync'])
        r,_=self.send('refresh');self.assertEqual(r.status_code,200)
        self.assertIn('STATUS:CANCELLED',self.text(path))

    def test_catalog_withdrawal_blocks_feed_and_clears_name_after_sync(self):
        path=self.create();self.work.discovery_excluded=True;self.work.save()
        self.assertEqual(self.client.get(path).status_code,503)
        cal.sync_owner(self.user.pk);content=self.text(path)
        self.assertIn('STATUS:CANCELLED',content);self.assertNotIn('测试',content)

    def test_rotate_revoke_and_replay_do_not_redisclose_secret(self):
        d=self.preview();r,body=self.send('create',d);path=r.data['feed_path']
        replay=self.client.post(BASE,body,format='json');self.assertTrue(replay.data['replayed']);self.assertIsNone(replay.data['feed_path'])
        r,_=self.send('rotate',acknowledged=True);new=r.data['feed_path'];self.assertNotEqual(new,path)
        self.assertEqual(self.client.get(path).status_code,404);self.text(new)
        r,_=self.send('revoke');self.assertEqual(r.status_code,200)
        self.assertEqual(self.client.get(new).status_code,404);self.assertFalse(cal.Event.objects.exists())
        self.assertTrue(UserAnimeRecord.objects.filter(pk=self.record.pk).exists())

    def test_permissions_owner_scoping_and_disabled_account(self):
        path=self.create();self.client.force_authenticate(self.other)
        self.assertEqual(self.preview()['subscription']['state'],'none')
        self.client.force_authenticate(None);self.assertIn(self.client.get(BASE).status_code,(401,403))
        self.assertIn('STATUS:CONFIRMED',self.text(path))
        self.user.is_active=False;self.user.save();self.assertEqual(self.client.get(path).status_code,404)

    def test_invalid_conditions_and_stale_previews_rejected(self):
        for query in ('?scope=all','?ids=100','?scope=selected&ids=100,100','?reminder=1','?scope=watching&scope=active','?user=2'):
            self.assertEqual(self.client.get(BASE+query).status_code,400,query)
        d=self.preview();body=copy.deepcopy(self.body);body['events'][0]['channel_name']='AT-X';self.publish(rehash(body))
        r,_=self.send('create',d);self.assertEqual(r.status_code,409)
        r,_=self.send('create',self.preview(),unexpected=True);self.assertEqual(r.status_code,400)

    def test_utf8_folding_escaping_and_log_redaction(self):
        self.work.title_zh='特殊,标题;\\\n'+('番剧'*90);self.work.save()
        path=self.create();raw=self.client.get(path).content
        self.assertTrue(all(len(line)<=75 for line in raw.split(b'\r\n')))
        decoded=raw.decode().replace('\r\n ','');self.assertIn('\\,',decoded);self.assertIn('\\;',decoded)
        self.assertNotIn(path,redact_calendar_url('GET '+path+' Referer='+path))

    def test_concurrent_same_operation_creates_one_subscription_and_receipt(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL lock verification')
        d=self.preview();body={'action':'create','revision':0,'operation_id':str(uuid4()),**d['choice'],'fingerprint':d['fingerprint'],'acknowledged':True}
        def run():
            try:return cal.command(self.user,body)
            finally:connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(lambda _:run(),range(2)))
        self.assertEqual(cal.Subscription.objects.count(),1);self.assertEqual(cal.Operation.objects.count(),1)
        self.assertEqual(sum(r['feed_path'] is not None for r in results),1)

    def test_feed_is_readonly_and_revoke_during_render_cannot_release_old_content(self):
        path=self.create()
        with CaptureQueriesContext(connection) as queries:self.text(path)
        self.assertFalse(any(re.match(r'\s*(INSERT|UPDATE|DELETE)',q['sql'],re.I) for q in queries))
        if connection.vendor!='postgresql':return
        original=cal.render
        def render_then_revoke(*args,**kwargs):
            content=original(*args,**kwargs)
            def revoke():
                try:cal.Subscription.objects.filter(user=self.user).update(state='revoked',token_hash=None,revision=99)
                finally:connections.close_all()
            with ThreadPoolExecutor(max_workers=1) as pool:pool.submit(revoke).result()
            return content
        with patch('anime.airing_calendar.render',side_effect=render_then_revoke):
            r=self.client.get(path)
        self.assertEqual(r.status_code,409);self.assertNotIn('VEVENT',str(r.data))

    def test_conflict_missing_and_broken_source_stop_precise_reminders(self):
        path=self.create('?scope=watching&reminder=15')
        body=copy.deepcopy(self.body);body['canonical']=[];body['events'][0]['conflict']=True
        self.publish(rehash(body));cal.sync_owner(self.user.pk)
        content=self.text(path);self.assertIn('STATUS:TENTATIVE',content);self.assertNotIn('VALARM',content)
        AiringState.objects.update(current=None);cal.sync_owner(self.user.pk)
        content=self.text(path);self.assertIn('STATUS:TENTATIVE',content);self.assertNotIn('VALARM',content)
        AiringState.objects.update(current_id=self.body['id']);AiringSnapshot.objects.filter(pk=self.body['id']).update(body={'invalid':True})
        self.assertEqual(self.client.get(path).status_code,503)

    def test_publisher_refreshes_opted_in_ledger_after_public_commit(self):
        from recommendations.airing_schedule import publish_schedule,CATALOG_FIELDS
        from recommendations.models import RecommendationAnime
        path=self.create();before=self.text(path)
        body=copy.deepcopy(self.body);body['observed_at']=(NOW+timedelta(minutes=1)).isoformat()
        body['events'][0].update(start='2026-12-06T17:25:00+00:00',end='2026-12-06T17:55:00+00:00')
        result=publish_schedule(rehash(body),expected_revision=1,catalog_rows=lambda:list(RecommendationAnime.objects.values(*CATALOG_FIELDS)))
        self.assertTrue(result['changed']);after=self.text(path)
        self.assertIn('DTSTART:20261206T172500Z',after)
        self.assertEqual(re.search('UID:(.*)',before)[1],re.search('UID:(.*)',after)[1])

    def test_capacity_rejects_complete_preview_instead_of_truncating(self):
        with patch('anime.airing_calendar.MAX_EVENTS',0):
            self.assertEqual(self.client.get(BASE).status_code,503)
        self.assertFalse(cal.Subscription.objects.exists());self.assertFalse(cal.Event.objects.exists())

    def test_recent_cancellation_retained_for_30_days_even_if_event_is_older(self):
        path=self.create()
        cal.Event.objects.update(start=NOW-timedelta(days=20),end=NOW-timedelta(days=20)+timedelta(minutes=30),state='cancelled',title='',channel='',source_url='',changed_at=NOW)
        with patch('anime.airing_calendar.timezone.now',return_value=NOW+timedelta(days=15)):
            self.assertIn('STATUS:CANCELLED',self.text(path))
        with patch('anime.airing_calendar.timezone.now',return_value=NOW+timedelta(days=31)):
            self.assertNotIn('BEGIN:VEVENT',self.text(path))

    def test_deployment_audit_checks_schema_and_source_without_private_writes(self):
        output=io.StringIO()
        with CaptureQueriesContext(connection) as queries:call_command('audit_airing_readiness',require_ready=True,stdout=output)
        report=json.loads(output.getvalue());self.assertTrue(report['f1_0030']);self.assertTrue(report['f3_0045']);self.assertTrue(report['ready']);self.assertEqual(report['future_episodes'],1)
        self.assertFalse(any(re.match(r'\s*(INSERT|UPDATE|DELETE)',q['sql'],re.I) for q in queries))
        self.assertFalse(cal.Subscription.objects.exists())
