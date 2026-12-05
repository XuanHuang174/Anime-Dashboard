from uuid import uuid4
from concurrent.futures import ThreadPoolExecutor
from django.contrib.auth import get_user_model
from django.core.cache import caches
from django.db import connection,close_old_connections
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase,APIClient
from .models import SiteFeedback


class SiteFeedbackTests(APITransactionTestCase):
    def setUp(self):
        caches['throttle'].clear();caches['default'].clear()
        self.user=get_user_model().objects.create_user('feedback-owner')
        self.other=get_user_model().objects.create_user('feedback-other')
        self.staff=get_user_model().objects.create_user('feedback-staff',is_staff=True,is_superuser=True)

    def body(self,**extra):
        return {'operation_id':str(uuid4()),'category':'issue','module':'catalog','bangumi_id':None,
            'description':'这是一条明确的问题描述。','contact':'','diagnostics':{},**extra}

    def submit(self,body=None,guest=True,status=200):
        r=self.client.post('/api/site-feedback/'+('guest/' if guest else ''),body or self.body(),format='json');self.assertEqual(r.status_code,status,r.data);self.assertIn('no-store',r['Cache-Control']);return r.data

    def test_guest_receipt_is_idempotent_without_public_lookup_or_identity_attachment(self):
        body=self.body(contact='guest@example.test');first=self.submit(body);self.assertEqual(first,self.submit(body));self.assertEqual(SiteFeedback.objects.count(),1)
        row=SiteFeedback.objects.get();self.assertIsNone(row.user_id);self.assertNotIn('127.0.0.1',row.actor_key)
        self.assertNotIn('description',first);self.assertNotIn('contact',first)
        self.assertEqual(self.client.get('/api/site-feedback/').status_code,401);self.assertEqual(self.client.get('/api/site-feedback/guest/').status_code,405)
        self.client.force_authenticate(self.user);self.assertEqual(self.client.get('/api/site-feedback/').data['count'],0)

    def test_owner_history_is_private_and_read_only(self):
        self.client.force_authenticate(self.user);first=self.submit(guest=False)
        with CaptureQueriesContext(connection) as queries:r=self.client.get('/api/site-feedback/')
        self.assertEqual(r.status_code,200);self.assertEqual(r.data['results'][0]['receipt'],first['receipt']);self.assertNotIn('staff_note',r.data['results'][0])
        self.assertFalse(any(q['sql'].lstrip().upper().startswith(('INSERT ','UPDATE ','DELETE ')) for q in queries))
        self.client.force_authenticate(self.other);self.assertEqual(self.client.get('/api/site-feedback/').data['count'],0)

    def test_diagnostics_are_opt_in_and_have_no_urls_or_private_payloads(self):
        self.submit(self.body(diagnostics={'module':'catalog','version':'public-workspace.e3.v1','viewport':[1440,900]}));row=SiteFeedback.objects.get();self.assertEqual(set(row.diagnostics),{'module','version','viewport'})
        caches['throttle'].clear()
        for bad in ({'url':'https://private.test/?token=secret'},{'module':'catalog','version':'old','viewport':[1440,900]},{'module':'journal','version':'public-workspace.e3.v1','viewport':[1440,900]},{'module':'catalog','version':'public-workspace.e3.v1','viewport':[True,100]}):
            self.submit(self.body(diagnostics=bad),status=400);caches['throttle'].clear()

    def test_unknown_fields_contact_and_content_bounds_are_rejected(self):
        for changes in ({'owner_id':self.other.pk},{'description':'短'},{'description':'长'*2001},{'contact':'invalid'},{'category':'bad'},{'module':'url'},{'bangumi_id':-1},{'diagnostics':['private']},{'description':'bad\0text'}):
            self.submit(self.body(**changes),status=400);caches['throttle'].clear()
        self.assertEqual(SiteFeedback.objects.count(),0)

    def test_foreign_or_changed_operation_cannot_disclose_or_duplicate(self):
        self.client.force_authenticate(self.user);body=self.body();self.submit(body,guest=False)
        self.submit({**body,'description':'改变了内容的反馈。'},guest=False,status=409)
        self.client.force_authenticate(self.other);self.submit(body,guest=False,status=409)
        self.assertEqual(SiteFeedback.objects.count(),1)

    def test_review_is_staff_only_versioned_and_private_notes_stay_private(self):
        self.client.force_authenticate(self.user);receipt=self.submit(guest=False)['receipt'];url=f'/api/staff/site-feedback/{receipt}/'
        body={'revision':0,'operation_id':str(uuid4()),'status':'resolved','public_reply':'问题已处理，谢谢反馈。','staff_note':'不应公开的处理备注'}
        self.assertEqual(self.client.patch(url,body,format='json').status_code,403)
        self.client.force_authenticate(self.staff)
        response=self.client.patch(url,body,format='json');self.assertEqual(response.status_code,200,response.data);self.assertEqual(response.data['item']['revision'],1)
        self.assertEqual(self.client.patch(url,body,format='json').data['item']['revision'],1)
        self.assertEqual(self.client.patch(url,{**body,'operation_id':str(uuid4())},format='json').status_code,409)
        self.client.force_authenticate(self.user);r=self.client.get('/api/site-feedback/').data['results'][0];self.assertEqual(r['public_reply'],'问题已处理，谢谢反馈。');self.assertNotIn('staff_note',r)

    def test_limits_rate_and_staff_queue_permissions(self):
        for _ in range(3):self.submit()
        self.submit(status=429)
        self.assertEqual(APIClient().get('/api/staff/site-feedback/').status_code,401)
        self.client.force_authenticate(self.user);self.assertEqual(self.client.get('/api/staff/site-feedback/').status_code,403)
        helper=get_user_model().objects.create_user('feedback-non-super-staff',is_staff=True)
        self.client.force_authenticate(helper);self.assertEqual(self.client.get('/api/staff/site-feedback/').status_code,403)
        self.client.force_authenticate(self.staff);self.assertEqual(self.client.get('/api/staff/site-feedback/').data['count'],3)

    def test_delete_account_clears_own_feedback_but_not_guest(self):
        self.submit();self.client.force_authenticate(self.user);self.submit(guest=False)
        self.user.delete();self.assertEqual(SiteFeedback.objects.count(),1);self.assertIsNone(SiteFeedback.objects.get().user_id)

    def test_concurrent_guest_receipts_do_not_duplicate_submission(self):
        if connection.vendor!='postgresql':self.skipTest('Requires PostgreSQL unique-key serialization')
        body=self.body()
        def run(_):
            close_old_connections()
            try:
                r=APIClient().post('/api/site-feedback/guest/',body,format='json');return r.status_code,r.data.get('receipt')
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,range(2)))
        self.assertEqual([r[0] for r in results],[200,200]);self.assertEqual(results[0][1],results[1][1]);self.assertEqual(SiteFeedback.objects.count(),1)

    def test_concurrent_staff_edits_accept_only_one_original_revision(self):
        if connection.vendor!='postgresql':self.skipTest('Requires PostgreSQL row locking')
        receipt=self.submit()['receipt']
        def run(n):
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(get_user_model().objects.get(pk=self.staff.pk));r=client.patch(f'/api/staff/site-feedback/{receipt}/',{'revision':0,'operation_id':str(uuid4()),'status':'working','public_reply':f'处理回复 {n}','staff_note':''},format='json');return r.status_code
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,range(2)))
        self.assertEqual(sorted(results),[200,409]);self.assertEqual(SiteFeedback.objects.get().revision,1)
