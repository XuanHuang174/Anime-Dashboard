from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import hashlib
import logging
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import connection, close_old_connections
from django.test.utils import CaptureQueriesContext
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITransactionTestCase, APIClient

from .models import Anime, UserAnimeRecord, WatchPlan, WatchPlanQueue, WatchEvent, PlanCalendarSubscription as Subscription, PlanCalendarEvent as Event, PlanCalendarOperation as Operation
from . import plan_calendar as calendar
from .calendar_logging import redact_calendar_url, CalendarSecretFilter

ENDPOINT = '/api/watch-plans/calendar/'


@override_settings(FRONTEND_URL='https://journal.example.test')
class PlanCalendarTests(APITransactionTestCase):
    def setUp(self):
        cache.clear()  # Isolate rate-limit budgets when run with public API suites.
        self.user = get_user_model().objects.create_user('calendar-owner')
        self.other = get_user_model().objects.create_user('calendar-other')
        self.client.force_authenticate(self.user)
        self.queue = WatchPlanQueue.objects.create(user=self.user)

    def work(self, planned='2030-02-03', *, owner=None, priority=1, state='pending', title='合成计划'):
        owner = owner or self.user
        queue, _ = WatchPlanQueue.objects.get_or_create(user=owner)
        anime = Anime.objects.create(chinese_title=title + uuid4().hex[:6], airing_period='2020-1')
        record = UserAnimeRecord.objects.create(user=owner, anime=anime, total_eps=12, review='私人长评不能出现在日历', personal_score=9)
        return WatchPlan.objects.create(record=record, queue=queue, planned_for=planned, priority=priority, state=state, purpose='first', note='不能输出的计划备注')

    def get(self, **params):
        response = self.client.get(ENDPOINT, params)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def change(self, action, *, body=None, expected=200, **fields):
        current = self.get()
        body = body or {'action': action, 'revision': current['revision'], 'queue_version': current['queue_version'], 'operation_id': str(uuid4()), **fields}
        response = self.client.post(ENDPOINT, body, format='json')
        self.assertEqual(response.status_code, expected, getattr(response, 'data', None))
        return response.data, body

    def create(self, scope='active'):
        data, _ = self.change('create', scope=scope, acknowledged=True)
        self.assertRegex(data['feed_path'], r'^/api/watch-plans/calendar/feed/[A-Za-z0-9_-]{43}\.ics$')
        return data

    def feed(self, path, expected=200):
        response = APIClient().get(path)
        self.assertEqual(response.status_code, expected, getattr(response, 'data', None))
        self.assertIn('no-store', response['Cache-Control'])
        return response.content.decode('utf-8').replace('\r\n ', '')

    def test_preview_and_download_never_create_subscription_or_change_private_data(self):
        self.work();self.work('2030-02');self.work('2030');self.work('');self.work(owner=self.other)
        before = list(UserAnimeRecord.objects.values())
        with CaptureQueriesContext(connection) as queries:
            data = self.get()
            response = self.client.get(ENDPOINT+'download/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(data['precision_counts'], {'day': 1, 'month': 1, 'year': 1, 'undated': 1, 'invalid': 0})
        self.assertEqual(data['count'], 1);self.assertEqual(data['total_active'], 4)
        self.assertEqual(list(UserAnimeRecord.objects.values()), before)
        self.assertEqual(Subscription.objects.count(), 0);self.assertEqual(Event.objects.count(), 0)
        for query in queries:
            self.assertFalse(query['sql'].lstrip().upper().startswith(('INSERT ', 'UPDATE ', 'DELETE ')))

    def test_feed_is_exact_day_all_day_private_and_token_hash_only(self):
        p = self.work();self.work('2030-02');other = self.work(owner=self.other, title='另一账号绝不可见')
        before = list(UserAnimeRecord.objects.values());data = self.create();path = data['feed_path']
        sub = Subscription.objects.get(user=self.user)
        token = path.split('/')[-1][:-4]
        self.assertEqual(sub.token_hash, hashlib.sha256(token.encode()).hexdigest());self.assertNotEqual(sub.token_hash, token)
        text = self.feed(path)
        self.assertEqual(text.count('BEGIN:VEVENT'), 1)
        self.assertIn('DTSTART;VALUE=DATE:20300203', text);self.assertIn('DTEND;VALUE=DATE:20300204', text)
        self.assertNotIn('TZID', text);self.assertNotIn('VALARM', text);self.assertNotIn('RRULE', text)
        self.assertNotIn('私人长评', text);self.assertNotIn('计划备注', text);self.assertNotIn(other.record.anime.chinese_title, text)
        self.assertIn(f'/dashboard?arrange={p.record_id}', text)
        self.assertNotIn(token, str(self.get()));self.assertEqual(list(UserAnimeRecord.objects.values()), before);self.assertEqual(WatchEvent.objects.count(), 0)

    def test_same_uid_updates_then_cancels_and_reactivates(self):
        p = self.work();path = self.create()['feed_path'];row = Event.objects.get();uid, seq = str(row.uid), row.sequence
        p.planned_for='2030-03-04';p.save();text = self.feed(path)
        self.assertIn(uid, text);self.assertIn('20300304', text);self.assertGreater(Event.objects.get().sequence, seq)
        p.planned_for='2030-03';p.save();text = self.feed(path)
        self.assertIn('STATUS:CANCELLED', text);self.assertNotIn(p.record.anime.chinese_title, text);self.assertNotIn('/dashboard', text)
        p.planned_for='2030-03-05';p.save();self.assertIn('STATUS:CONFIRMED', self.feed(path));self.assertEqual(str(Event.objects.get().uid), uid)
        p.state='completed';p.save();self.assertIn('STATUS:CANCELLED', self.feed(path))

    def test_delete_and_restore_keep_cancellation_without_deleted_title(self):
        p = self.work();path = self.create()['feed_path'];uid = str(Event.objects.get().uid)
        p.record.delete();text=self.feed(path)
        self.assertIn(uid, text);self.assertIn('STATUS:CANCELLED', text);self.assertEqual(Event.objects.get().summary,'已取消的观看计划')
        Event.objects.update(changed_at=timezone.now()-timedelta(days=31))
        self.assertNotIn('BEGIN:VEVENT', self.feed(path))

    def test_scope_never_reveals_excluded_plans_and_changes_cancel_previous_events(self):
        high=self.work(priority=1);low=self.work(priority=2,title='低优先级')
        path=self.create('high')['feed_path'];self.assertEqual(Event.objects.count(),1)
        self.assertNotIn(low.record.anime.chinese_title,self.feed(path))
        high.priority=2;high.save();self.assertIn('STATUS:CANCELLED',self.feed(path))
        low.priority=1;low.save();self.assertIn(low.record.anime.chinese_title,self.feed(path))
        self.change('scope',scope='active');self.assertEqual(Event.objects.filter(cancelled=False).count(),2)
        self.change('scope',scope='high');self.assertEqual(Event.objects.filter(cancelled=False).count(),1)

    def test_pause_resume_rotate_revoke_and_lost_receipt(self):
        self.work();created=self.create();old=created['feed_path'];uid=str(Event.objects.get().uid)
        self.change('pause');self.assertIn('STATUS:CANCELLED',self.feed(old))
        self.change('resume');self.assertIn('STATUS:CONFIRMED',self.feed(old))
        changed,body=self.change('rotate',acknowledged=True);self.feed(old,404);new=changed['feed_path'];self.assertIn(uid,self.feed(new))
        replay,_=self.change('rotate',body=body);self.assertTrue(replay['replayed']);self.assertIsNone(replay['feed_path']);self.assertIn(uid,self.feed(new))
        self.change('revoke');self.feed(new,404);self.assertEqual(Event.objects.count(),0);self.assertEqual(WatchPlan.objects.count(),1)
        again=self.create();self.assertNotEqual(again['feed_path'],new)

    def test_titles_update_but_notes_and_scores_do_not_change_events(self):
        p=self.work();path=self.create()['feed_path'];revision=self.get()['revision']
        p.note='换一个秘密';p.save();self.assertEqual(self.get()['revision'],revision)
        record=p.record;record.private_chinese_title='修改后的私人作品名';record.save()
        self.assertIn('修改后的私人作品名',self.feed(path));self.assertGreater(self.get()['revision'],revision)

    def test_invalid_state_owner_revision_and_payload_fail_closed(self):
        self.work();before=self.get();data=self.create()
        body={'action':'pause','revision':before['revision'],'queue_version':before['queue_version'],'operation_id':str(uuid4())}
        self.change('pause',body=body,expected=409)
        for extra in ({'scope':'wrong','acknowledged':True},{'scope':'active','acknowledged':False}):
            fresh=self.get();response=self.client.post(ENDPOINT,{'action':'create','revision':fresh['revision'],'queue_version':fresh['queue_version'],'operation_id':str(uuid4()),**extra},format='json');self.assertEqual(response.status_code,400)
        for query in ('owner_id=1','scope=high&scope=active','page=0','page=2','scope=wrong'):
            self.assertEqual(self.client.get(ENDPOINT+'?'+query).status_code,400)
        anonymous=APIClient();self.assertEqual(anonymous.get(ENDPOINT).status_code,401)
        self.client.force_authenticate(self.other);self.assertEqual(self.get()['count'],0);self.assertEqual(self.get()['subscription']['state'],'none')
        get_user_model().objects.filter(pk=self.user.pk).update(is_active=False);self.feed(data['feed_path'],404)

    def test_concurrent_revoke_or_edit_before_release_blocks_feed(self):
        p=self.work();path=self.create()['feed_path'];original=calendar.render_ics
        def change(*args,**kwargs):
            text=original(*args,**kwargs);p.planned_for='2030-04-01';p.save();return text
        with patch('anime.plan_calendar.render_ics',side_effect=change):self.feed(path,409)

    def test_utf8_lines_text_escaping_and_capacity_never_truncate(self):
        self.work(title='中文,分号;反斜线\\'+('长标题'*35));path=self.create()['feed_path']
        response=APIClient().get(path);lines=response.content.split(b'\r\n');self.assertTrue(all(len(line)<=75 for line in lines))
        text=self.feed(path);self.assertIn('\\,',text);self.assertIn('\\;',text);self.assertIn('\\\\',text)
        self.work('9999-12-31');self.assertEqual(self.get()['precision_counts']['invalid'],1)
        with patch('anime.plan_calendar.MAX_EVENTS',0):self.feed(path,503)
        with patch('anime.plan_calendar.MAX_PLANS',0):self.assertEqual(self.client.get(ENDPOINT).status_code,503)

    def test_cascade_account_delete_and_secret_log_redaction(self):
        self.work();path=self.create()['feed_path'];self.user.delete();self.feed(path,404)
        self.assertEqual(Event.objects.count(),0);self.assertEqual(Operation.objects.count(),0)
        record=logging.LogRecord('django.server',logging.INFO,'',1,'GET %s 404',(path,),None)
        CalendarSecretFilter().filter(record);self.assertNotIn(path,record.getMessage());self.assertIn('<redacted>',record.getMessage())
        self.assertNotIn(path,redact_calendar_url('Referer: '+path))

    def test_real_history_completion_and_plan_commands_keep_calendar_in_sync(self):
        p=self.work();path=self.create()['feed_path']
        current=self.client.get(f'/api/records/{p.record_id}/watch-plan/').data
        response=self.client.post(f'/api/records/{p.record_id}/watch-plan/',{'action':'remove','version':current['version'],'operation_id':str(uuid4())},format='json')
        self.assertEqual(response.status_code,200,response.data);self.assertIn('STATUS:CANCELLED',self.feed(path))
        current=self.client.get(f'/api/records/{p.record_id}/watch-plan/').data
        response=self.client.post(f'/api/records/{p.record_id}/watch-plan/',{'action':'enroll','version':current['version'],'operation_id':str(uuid4()),'planned_for':'2030-01-01'},format='json')
        self.assertEqual(response.status_code,200,response.data);self.assertIn('STATUS:CONFIRMED',self.feed(path))

    def test_real_date_edit_updates_feed_without_changing_record(self):
        p=self.work();path=self.create()['feed_path'];before=list(UserAnimeRecord.objects.values())
        uid=Event.objects.get().uid
        current=self.client.get(f'/api/records/{p.record_id}/watch-plan/').data
        response=self.client.post(f'/api/records/{p.record_id}/watch-plan/',{'action':'update','version':current['version'],'operation_id':str(uuid4()),'planned_for':'2031-02-03'},format='json')
        self.assertEqual(response.status_code,200,response.data)
        self.assertIn('DTSTART;VALUE=DATE:20310203',self.feed(path));self.assertEqual(Event.objects.get().uid,uid)
        self.assertEqual(list(UserAnimeRecord.objects.values()),before)

    def test_invalid_partial_dates_are_not_guessed_and_bad_origin_fails_closed(self):
        self.work('0000');self.work('2030-00');self.work('2030-13')
        self.assertEqual(self.get()['precision_counts']['invalid'],3)
        for origin in ('https://site.test/?injected=1','https://person:secret@site.test','https://site.test/\nURL:bad','javascript:bad'):
            with self.settings(FRONTEND_URL=origin):
                self.assertEqual(self.client.get(ENDPOINT+'download/').status_code,400)


    def test_concurrent_mutations_share_one_subscription_and_original_uuid(self):
        if connection.vendor!='postgresql':self.skipTest('Requires PostgreSQL row locking')
        self.work();current=self.get();body={'action':'create','revision':current['revision'],'queue_version':current['queue_version'],'operation_id':str(uuid4()),'scope':'active','acknowledged':True}
        def worker(_):
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(get_user_model().objects.get(pk=self.user.pk));response=client.post(ENDPOINT,body,format='json');return response.status_code,response.data['feed_path'] is not None
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(worker,range(2)))
        self.assertEqual(sorted(results),[(200,False),(200,True)]);self.assertEqual(Subscription.objects.count(),1);self.assertEqual(Operation.objects.count(),1)
