import base64
import json
from datetime import timedelta
from uuid import uuid4
from unittest.mock import patch
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import connection
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITransactionTestCase
from . import test_import_plans as base
from .models import UserAnimeRecord,JournalPosterJob,JournalImportOperation
from .journal_posters import canonical

PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')
SOURCE='https://lain.bgm.tv/pic/cover/l/synthetic.jpg'


@override_settings(MEDIA_URL='https://media.xh-anime.com/',STORAGES={
    'default':{'BACKEND':'django.core.files.storage.InMemoryStorage'},
    'staticfiles':{'BACKEND':'django.contrib.staticfiles.storage.StaticFilesStorage'}})
class JournalPosterTests(APITransactionTestCase):
    collection=base.ImportPlanTests.collection
    post=base.ImportPlanTests.post
    create=base.ImportPlanTests.create
    read=base.ImportPlanTests.read
    ready=base.ImportPlanTests.ready
    body=base.ImportPlanTests.body
    decide=base.ImportPlanTests.decide
    apply=base.ImportPlanTests.apply

    def setUp(self):
        base.ImportPlanTests.setUp(self)
        self.details_mock.side_effect=lambda sid:{'bangumi_id':sid,'chinese_title':f'来源作品 {sid}',
            'japanese_title':f'Source {sid}','airing_period':'2026-01','poster_url':SOURCE,'studio':'来源公司'}

    def image(self,*_):return ContentFile(PNG,name='synthetic.png')

    def work(self,sid=900001,**fields):
        record=base.ImportPlanTests.work(self,sid)
        if fields:
            for key,value in fields.items():setattr(record,key,value)
            record.save(update_fields=list(fields))
        return record

    def run_job(self,job,code=200):
        response=self.client.post(f'/api/journal-posters/{job}/run/',{},format='json')
        self.assertEqual(response.status_code,code,response.data);return response.data

    def imported(self):
        plan=self.ready();receipt=self.apply(plan,self.decide(plan,'create'))
        return plan,receipt,UserAnimeRecord.objects.get(user=self.user)

    def test_preview_never_downloads_or_creates_jobs_apply_only_schedules_private_media(self):
        with patch('anime.journal_posters.download',side_effect=AssertionError('no IO')):
            plan=self.ready();self.assertFalse(JournalPosterJob.objects.exists())
            receipt=self.apply(plan,self.decide(plan,'create'))
        self.assertEqual(len(receipt['poster_job_ids']),1)
        record=UserAnimeRecord.objects.get(user=self.user)
        self.assertFalse(record.private_poster_image);self.assertEqual(record.private_poster_url,SOURCE)
        self.assertFalse(record.anime.poster_image)

    def test_media_io_is_outside_transactions_display_uses_media_and_sync_has_no_false_diff(self):
        plan,receipt,record=self.imported();states=[]
        def download(_):states.append(connection.in_atomic_block);return self.image()
        save=default_storage.save
        def upload(*args,**kwargs):states.append(connection.in_atomic_block);return save(*args,**kwargs)
        with patch('anime.journal_posters.download',side_effect=download),patch.object(default_storage,'save',side_effect=upload):
            result=self.run_job(receipt['poster_job_ids'][0]);self.assertEqual(result['state'],'saved')
        self.assertEqual(states,[False,False]);record.refresh_from_db()
        displayed=self.client.get(f'/api/records/{record.pk}/').data['anime']
        self.assertTrue(displayed['poster_image'].startswith('https://media.xh-anime.com/records/posters/imports/'))
        self.assertFalse(record.anime.poster_image)
        row=self.ready()['items'][0]
        self.assertFalse(next(f for f in row['comparison']['fields'] if f['field']=='poster_url')['changed'])

    def test_completed_job_replay_and_upload_response_loss_do_not_download_again(self):
        _,receipt,_=self.imported();job=JournalPosterJob.objects.get(pk=receipt['poster_job_ids'][0])
        job.storage_name=default_storage.save('records/posters/imports/prepared.png',self.image())
        job.image_size=len(PNG);job.state='processing';job.lease_until=timezone.now()-timedelta(seconds=1);job.save()
        with patch('anime.journal_posters.download',side_effect=AssertionError('must reuse staged object')):
            self.assertEqual(self.run_job(job.pk)['state'],'saved')
            self.assertEqual(self.run_job(job.pk)['state'],'saved')

    def test_source_update_failure_keeps_old_cover_and_retry_can_replace_it(self):
        record=self.work(private_poster_url='https://example.org/old.jpg')
        old=default_storage.save('records/posters/custom.png',self.image())
        record.private_poster_image.name=old;record.save(update_fields=['private_poster_image'])
        plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['poster_url']))
        record.refresh_from_db();self.assertEqual(record.private_poster_image.name,old)
        with patch('anime.journal_posters.download',return_value=None):self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'failed')
        record.refresh_from_db();self.assertEqual(record.private_poster_image.name,old)
        with patch('anime.journal_posters.download',side_effect=self.image):self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'saved')
        record.refresh_from_db();self.assertNotEqual(record.private_poster_image.name,old)
        undo=self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual(undo['results'][0]['status'],'restored');record.refresh_from_db()
        self.assertEqual(record.private_poster_image.name,old);self.assertEqual(record.private_poster_url,'https://example.org/old.jpg')

    def test_storage_failure_is_nonfatal_and_keeps_user_cover(self):
        _,receipt,record=self.imported()
        with self.assertLogs('anime.journal_posters',level='ERROR'),patch('anime.journal_posters.download',side_effect=self.image),patch.object(default_storage,'save',side_effect=OSError('synthetic R2 outage')):
            self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'failed')
        self.assertTrue(UserAnimeRecord.objects.filter(pk=record.pk).exists())

    def test_user_cover_change_during_download_is_preserved(self):
        _,receipt,record=self.imported()
        def download(_):
            record.private_poster_url='https://example.org/user-replacement.jpg';record.save(update_fields=['private_poster_url'])
            return self.image()
        with patch('anime.journal_posters.download',side_effect=download):self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'skipped')
        record.refresh_from_db();self.assertEqual(record.private_poster_url,'https://example.org/user-replacement.jpg');self.assertFalse(record.private_poster_image)

    def test_later_review_is_preserved_and_prevents_original_undo(self):
        plan,receipt,record=self.imported()
        record.review='导入后用户修改';record.save(update_fields=['review'])
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(receipt['poster_job_ids'][0])
        result=self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual(result['results'][0]['status'],'skipped');record.refresh_from_db();self.assertEqual(record.review,'导入后用户修改')

    def test_hosting_does_not_prevent_pristine_creation_undo_or_later_field_undo(self):
        plan,receipt,record=self.imported()
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(receipt['poster_job_ids'][0])
        result=self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual(result['results'][0]['status'],'removed');self.assertFalse(UserAnimeRecord.objects.filter(pk=record.pk).exists())

    def test_pending_media_does_not_break_undo_of_later_unrelated_field(self):
        _,first,record=self.imported();self.collections[0]['comment']='下一次来源修改'
        plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['review']))
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(first['poster_job_ids'][0])
        record.refresh_from_db();key=record.private_poster_image.name
        result=self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual(result['results'][0]['status'],'restored');record.refresh_from_db()
        self.assertEqual(record.private_poster_image.name,key);self.assertEqual(record.review,'来源短评')

    def test_manual_switch_to_an_old_asset_is_not_mistaken_for_housekeeping(self):
        _,first,record=self.imported()
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(first['poster_job_ids'][0])
        record.refresh_from_db();old=record.private_poster_image.name
        self.details_mock.side_effect=lambda sid:{'bangumi_id':sid,'chinese_title':f'来源作品 {sid}',
            'japanese_title':f'Source {sid}','airing_period':'2026-01','poster_url':SOURCE+'?new=1'}
        plan=self.ready();second=self.apply(plan,self.decide(plan,'source',['poster_url']))
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(second['poster_job_ids'][0])
        record.refresh_from_db();record.private_poster_image.name=old;record.save(update_fields=['private_poster_image'])
        result=self.post(f"{plan['id']}/undo/",{'operation_id':second['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual(result['results'][0]['status'],'skipped')

    def test_undo_cancels_unfinished_image_work(self):
        record=self.work();plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['poster_url']))
        self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        with patch('anime.journal_posters.download',side_effect=AssertionError('cancelled work')):
            self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'skipped')

    def test_export_restore_preserves_media_url_and_original_cover_identity(self):
        _,receipt,_=self.imported()
        with patch('anime.journal_posters.download',side_effect=self.image):self.run_job(receipt['poster_job_ids'][0])
        raw=json.loads(self.client.get('/api/export/').content)
        self.assertTrue(raw['records'][0]['anime']['poster_url'].startswith('https://media.xh-anime.com/'))
        with patch('anime.journal_posters.download',side_effect=AssertionError('no restore IO')):
            response=self.client.post('/api/import/',raw,format='json');self.assertEqual(response.status_code,200,response.data)
        row=self.ready()['items'][0]
        self.assertFalse(next(f for f in row['comparison']['fields'] if f['field']=='poster_url')['changed'])

    def test_failed_later_record_rolls_back_all_tasks_without_storage_io(self):
        self.collections.append({**self.collection(900002),'ep_status':99})
        plan=self.ready()
        with patch('anime.journal_posters.download',side_effect=AssertionError('no transaction IO')):
            self.apply(plan,self.decide(plan,'create'),self.decide(plan,'create',index=1),code=400)
        self.assertFalse(UserAnimeRecord.objects.filter(user=self.user).exists());self.assertFalse(JournalPosterJob.objects.exists())

    def test_deleted_or_restored_record_is_skipped_before_any_image_io(self):
        _,receipt,record=self.imported()
        raw=json.loads(self.client.get('/api/export/').content)
        response=self.client.post('/api/import/',raw,format='json');self.assertEqual(response.status_code,200,response.data)
        with patch('anime.journal_posters.download',side_effect=AssertionError('stale record')):
            self.assertEqual(self.run_job(receipt['poster_job_ids'][0])['state'],'skipped')

    def test_concurrent_same_image_is_claimed_once_without_holding_record_locks_during_io(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL row locks required')
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event
        from django.db import close_old_connections
        from rest_framework.test import APIClient
        _,receipt,_=self.imported();job_id=receipt['poster_job_ids'][0];started=Event();release=Event()
        def download(_):started.set();self.assertTrue(release.wait(10));return self.image()
        def request():
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(self.user)
                return client.post(f'/api/journal-posters/{job_id}/run/',{},format='json').status_code
            finally:close_old_connections()
        with patch('anime.journal_posters.download',side_effect=download) as fetch,ThreadPoolExecutor(max_workers=2) as pool:
            first=pool.submit(request);self.assertTrue(started.wait(10))
            try:self.assertEqual(pool.submit(request).result(timeout=10),409)
            finally:release.set()
            self.assertEqual(first.result(timeout=10),200);self.assertEqual(fetch.call_count,1)

    def test_repair_is_explicit_owner_scoped_skips_custom_and_media_urls(self):
        record=self.work(private_poster_url=SOURCE)
        self.work(900002,private_poster_url='https://media.xh-anime.com/already.jpg')
        custom=self.work(900003,private_poster_url=SOURCE);custom.private_poster_image.name='records/custom.png';custom.save(update_fields=['private_poster_image'])
        self.work(900004,private_poster_url='https://example.org/manual.jpg')
        preview=self.client.get('/api/journal-posters/preview/').data
        self.assertEqual(preview['eligible'],1);self.assertFalse(JournalPosterJob.objects.exists())
        body={'token':preview['token'],'request_id':str(uuid4())}
        result=self.client.post('/api/journal-posters/',body,format='json');self.assertEqual(result.status_code,200,result.data)
        job=result.data['job_ids'][0];self.assertEqual(JournalPosterJob.objects.get().record_id,record.pk)
        self.assertEqual(self.client.post('/api/journal-posters/',body,format='json').data['job_ids'],[job])
        self.client.force_authenticate(self.other);self.run_job(job,404)
        self.assertEqual(self.client.get('/api/journal-posters/').data['remaining'],0)

    def test_repair_preview_changes_and_active_claims_fail_safely(self):
        record=self.work(private_poster_url=SOURCE)
        preview=self.client.get('/api/journal-posters/preview/').data
        record.private_poster_url=SOURCE+'?new=1';record.save(update_fields=['private_poster_url'])
        response=self.client.post('/api/journal-posters/',{'token':preview['token'],'request_id':str(uuid4())},format='json')
        self.assertEqual(response.status_code,409);self.assertFalse(JournalPosterJob.objects.exists())
        _,receipt,_=self.imported_other_source()
        job=JournalPosterJob.objects.get(pk=receipt['poster_job_ids'][0]);job.state='processing';job.lease_until=timezone.now()+timedelta(minutes=1);job.save()
        with patch('anime.journal_posters.download',side_effect=AssertionError('active lease')):self.run_job(job.pk,409)

    def test_bulk_repair_uses_bounded_database_queries(self):
        from django.test.utils import CaptureQueriesContext
        for n in range(40):self.work(901000+n,private_poster_url=SOURCE)
        preview=self.client.get('/api/journal-posters/preview/').data
        with CaptureQueriesContext(connection) as queries:
            response=self.client.post('/api/journal-posters/',{'token':preview['token'],'request_id':str(uuid4())},format='json')
        self.assertEqual(response.status_code,200,response.data);self.assertEqual(len(response.data['job_ids']),40)
        self.assertLessEqual(len(queries),18)

    def test_cloud_task_reuses_existing_backend_with_bounded_timeout(self):
        from .journal_posters import storage_backend
        config={'default':{'BACKEND':'storages.backends.s3boto3.S3Boto3Storage','OPTIONS':{'bucket_name':'synthetic-test-only','signature_version':'s3v4','custom_domain':'media.xh-anime.com'}}}
        with override_settings(STORAGES=config),patch('anime.journal_posters.import_string') as factory:
            storage_backend();options=factory.return_value.call_args.kwargs
        self.assertEqual(options['bucket_name'],'synthetic-test-only');self.assertEqual(options['custom_domain'],'media.xh-anime.com')
        self.assertEqual(options['client_config'].connect_timeout,5);self.assertEqual(options['client_config'].read_timeout,10)
        self.assertEqual(options['client_config'].signature_version,'s3v4');self.assertEqual(options['client_config'].retries['total_max_attempts'],2)

    def imported_other_source(self):
        self.collections=[self.collection(900002)];plan=self.ready();receipt=self.apply(plan,self.decide(plan,'create'))
        return plan,receipt,UserAnimeRecord.objects.get(user=self.user,anime__bgm_id=900002)

    def test_record_delete_can_finish_while_poster_waits_for_record_lock(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL FK row locks required')
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event
        from django.db import close_old_connections,transaction
        from rest_framework.test import APIClient
        from .import_plans import owner_lock
        from .signals import suppress_showcase_cleanup
        _,receipt,record=self.imported();locked=Event();owner_ready=Event()
        def own(user):owner_lock(user);owner_ready.set()
        def delete():
            close_old_connections()
            try:
                with transaction.atomic():
                    row=UserAnimeRecord.objects.select_for_update().get(pk=record.pk);locked.set()
                    self.assertTrue(owner_ready.wait(10))
                    with suppress_showcase_cleanup():row.delete()
                return True
            finally:close_old_connections()
        def request():
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(self.user)
                return client.post(f"/api/journal-posters/{receipt['poster_job_ids'][0]}/run/",{},format='json')
            finally:close_old_connections()
        with patch('anime.import_plans.owner_lock',side_effect=own),patch('anime.journal_posters.download',side_effect=AssertionError('deleted record')),ThreadPoolExecutor(max_workers=2) as pool:
            writer=pool.submit(delete);self.assertTrue(locked.wait(10));reader=pool.submit(request)
            self.assertTrue(writer.result(timeout=12));response=reader.result(timeout=12)
        self.assertEqual(response.status_code,200,response.data);self.assertEqual(response.data['state'],'skipped')

    @override_settings(BANGUMI_PROXY_IMAGE='https://configured-proxy.example')
    def test_download_uses_official_then_configured_proxy_and_refuses_arbitrary_sources(self):
        from .journal_posters import download
        with patch('anime.journal_posters.MetadataScraper.download_bangumi_poster',side_effect=[None,self.image()]) as fetch:
            self.assertIsNotNone(download(SOURCE));self.assertEqual(fetch.call_args_list[0].args,(SOURCE,))
            self.assertEqual(fetch.call_args_list[1].args,('https://configured-proxy.example/pic/cover/l/synthetic.jpg',))
        for value in ('https://lain.bgm.tv.evil.example/x','https://user:pass@lain.bgm.tv/x','http://127.0.0.1/x','https://lain.bgm.tv:8000/x'):
            self.assertEqual(canonical(value),'')
