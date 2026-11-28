import json
from datetime import timedelta
from uuid import uuid4
from django.utils import timezone
from . import test_import_plans as base
from rest_framework.test import APITransactionTestCase
from .models import JournalImportPlan,JournalImportOperation,JournalSyncBaseline,UserAnimeRecord,WatchEvent,Anime


class ImportF3Tests(APITransactionTestCase):
    setUp=base.ImportPlanTests.setUp
    collection=base.ImportPlanTests.collection
    work=base.ImportPlanTests.work
    post=base.ImportPlanTests.post
    create=base.ImportPlanTests.create
    read=base.ImportPlanTests.read
    ready=base.ImportPlanTests.ready
    body=base.ImportPlanTests.body
    decide=base.ImportPlanTests.decide
    apply=base.ImportPlanTests.apply
    def control(self,plan,action,code=200,**extra):
        return self.post(f"{plan['id']}/control/",{'action':action,'revision':plan['revision'],**extra},code)

    def test_three_way_conflicts_require_specific_acknowledgement(self):
        record=self.work();initial=self.ready();self.apply(initial,self.decide(initial,'keep'))
        record.review='后来本地修改';record.save(update_fields=['review']);self.collections[0]['comment']='后来来源修改'
        plan=self.ready();self.assertEqual(plan['counts'],{'conflict':1})
        field=next(f for f in plan['items'][0]['comparison']['fields'] if f['field']=='review')
        self.assertEqual(field['change_type'],'conflict');self.assertEqual(field['baseline_local'],'本地长评');self.assertEqual(field['baseline_source'],'来源短评')
        self.apply(plan,self.decide(plan,'source',['review']),code=400)
        decision={**self.decide(plan,'source',['review']),'conflict_fields':['review']}
        self.apply(plan,decision);record.refresh_from_db();self.assertEqual(record.review,'后来来源修改')

    def test_pause_draft_resume_listing_and_original_pending_survive_reloads(self):
        self.work();plan=self.ready();choice=self.decide(plan,'source',['review'])
        self.control(plan,'draft',choices=[choice]);paused=self.control(self.read(plan),'pause')
        self.assertTrue(paused['paused']);self.apply(plan,choice,code=409)
        loaded=self.read(plan);self.assertEqual(loaded['draft'][0]['item_id'],choice['item_id'])
        listed=self.client.get('/api/import-plans/').data;self.assertTrue(listed['results'][0]['has_draft'])
        resumed=self.control(loaded,'resume');self.assertFalse(resumed['paused'])
        loaded=self.read(plan);body=self.body(loaded,[choice]);self.control(loaded,'prepare',request=body)
        self.assertEqual(self.read(plan)['pending'],body)
        first=self.post(f"{plan['id']}/apply/",body)
        self.assertEqual(self.read(plan)['pending'],None);self.assertEqual(self.read(plan)['draft'],[])
        self.assertTrue(self.post(f"{plan['id']}/apply/",body)['replayed'])
        self.assertEqual(first['operation_id'],body['operation_id'])

    def test_resolve_cancels_not_applied_request_and_late_apply_cannot_write(self):
        record=self.work();plan=self.ready();body=self.body(plan,[self.decide(plan,'source',['review'])])
        self.control(plan,'prepare',request=body)
        resolved=self.control(plan,'resolve',operation_id=body['operation_id']);self.assertTrue(resolved['not_applied'])
        self.post(f"{plan['id']}/apply/",body,409);record.refresh_from_db();self.assertEqual(record.review,'本地长评')

    def test_resolve_committed_operation_returns_original_receipt(self):
        self.work();plan=self.ready();body=self.body(plan,[self.decide(plan,'keep')])
        receipt=self.post(f"{plan['id']}/apply/",body)
        result=self.control(plan,'resolve',operation_id=body['operation_id'])
        self.assertFalse(result['not_applied']);self.assertEqual(result['resolved'],receipt)

    def test_refresh_recompares_frozen_source_and_clears_stale_draft(self):
        record=self.work();plan=self.ready();self.control(plan,'draft',choices=[self.decide(plan,'keep')])
        record.review='后来填写';record.save(update_fields=['review'])
        changed=self.control(self.read(plan),'refresh',item_ids=[plan['items'][0]['id']])
        current=self.read(plan);self.assertGreater(changed['revision'],plan['revision']);self.assertEqual(current['draft'],[])
        self.assertEqual(next(f for f in current['items'][0]['comparison']['fields'] if f['field']=='review')['before'],'后来填写')
        self.apply(current,self.decide(current,'keep'))

    def test_conditional_undo_restores_fields_baseline_and_appends_history_evidence(self):
        record=self.work();plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['review','watched_eps']))
        request={'operation_id':receipt['operation_id'],'undo_id':str(uuid4())}
        result=self.post(f"{plan['id']}/undo/",request)
        self.assertEqual(result['results'][0]['status'],'restored');record.refresh_from_db()
        self.assertEqual(record.review,'本地长评');self.assertEqual(record.watched_eps,3);self.assertEqual(record.watch_revision,2)
        self.assertEqual(list(record.watch_events.values_list('kind',flat=True)),['change','undo'])
        self.assertFalse(JournalSyncBaseline.objects.exists());self.assertTrue(self.post(f"{plan['id']}/undo/",request)['replayed'])

    def test_conditional_undo_skips_later_private_changes_and_removes_pristine_additions_only(self):
        record=self.work();self.collections.append(self.collection(900002));plan=self.ready()
        receipt=self.apply(plan,self.decide(plan,'source',['review']),self.decide(plan,'create',index=1))
        record.review='之后的新长评';record.save(update_fields=['review'])
        result=self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        self.assertEqual([r['status'] for r in result['results']],['skipped','removed']);record.refresh_from_db();self.assertEqual(record.review,'之后的新长评')
        self.assertEqual(UserAnimeRecord.objects.count(),1);self.assertEqual(Anime.objects.count(),2)

    def test_undo_expiry_private_download_and_owner_boundaries(self):
        self.work();plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['review']))
        report=self.client.get(f"/api/import-plans/{plan['id']}/report/")
        self.assertEqual(report.status_code,200);self.assertIn('attachment',report['Content-Disposition']);self.assertIn('no-store',report['Cache-Control'])
        self.assertNotIn('本地长评',report.content.decode());self.assertNotIn('来源短评',report.content.decode())
        private=self.client.get(f"/api/import-plans/{plan['id']}/report/?include_private=true");self.assertIn('来源短评',private.content.decode())
        JournalImportOperation.objects.update(created_at=timezone.now()-timedelta(days=8))
        self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())},409)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get('/api/import-plans/').data['count'],0)
        self.post(f"{plan['id']}/control/",{'action':'pause','revision':0},404)
        self.assertEqual(self.client.get(f"/api/import-plans/{plan['id']}/report/").status_code,404)

    def test_draft_stale_write_and_whole_restore_invalidate_old_pending(self):
        self.work();plan=self.ready();draft=self.control(plan,'draft',choices=[self.decide(plan,'keep')])
        self.control(plan,'draft',code=409,choices=[])
        raw=json.loads(self.client.get('/api/export/').content);current=self.read(plan)
        body=self.body(current,[self.decide(current,'keep')]);self.control(current,'prepare',request=body)
        restored=self.client.post('/api/import/',raw,format='json');self.assertEqual(restored.status_code,200,restored.data)
        latest=self.read(plan);self.assertEqual(latest['status'],'invalid');self.assertIsNone(latest['pending']);self.assertEqual(latest['draft'],[])
        self.post(f"{plan['id']}/apply/",body,409)

    def test_progress_undo_restores_existing_plan_intention(self):
        from .models import WatchPlan,WatchPlanQueue
        record=self.work();queue=WatchPlanQueue.objects.create(user=self.user)
        watch=WatchPlan.objects.create(record=record,queue=queue,purpose='continue',state='ongoing',target_round_number=1,priority=1,planned_for='2026-12',note='私人安排')
        self.collections[0].update(type=2,ep_status=12)
        plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['watch_status','watched_eps']))
        watch.refresh_from_db();self.assertEqual(watch.state,'completed')
        self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        watch.refresh_from_db();self.assertEqual((watch.state,watch.priority,watch.planned_for,watch.note),('ongoing',1,'2026-12','私人安排'))

    def test_prune_only_old_task_rows_preserves_journal_and_baseline(self):
        from django.core.management import call_command
        from io import StringIO
        self.work();plan=self.ready();self.apply(plan,self.decide(plan,'keep'))
        JournalImportPlan.objects.filter(pk=plan['id']).update(created_at=timezone.now()-timedelta(days=31))
        call_command('prune_import_plans',stdout=StringIO())
        self.assertFalse(JournalImportPlan.objects.exists());self.assertEqual(UserAnimeRecord.objects.count(),1);self.assertEqual(JournalSyncBaseline.objects.count(),1)

    def test_legacy_metadata_undo_restores_original_visible_snapshot(self):
        record=self.work();UserAnimeRecord.objects.filter(pk=record.pk).update(metadata_initialized=False)
        plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['studio']))
        self.post(f"{plan['id']}/undo/",{'operation_id':receipt['operation_id'],'undo_id':str(uuid4())})
        record.refresh_from_db();self.assertEqual(record.effective_anime_metadata()['studio'],'原公共公司')

    def test_concurrent_original_undo_is_exactly_once(self):
        from django.db import connection,close_old_connections
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL row locks required')
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient
        self.work();plan=self.ready();receipt=self.apply(plan,self.decide(plan,'source',['review']))
        body={'operation_id':receipt['operation_id'],'undo_id':str(uuid4())};barrier=Barrier(2)
        def write(_):
            close_old_connections()
            try:
                client=APIClient();client.force_authenticate(get_user_model().objects.get(pk=self.user.pk));barrier.wait(timeout=10)
                response=client.post(f"/api/import-plans/{plan['id']}/undo/",body,format='json');return response.status_code,response.data.get('replayed')
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(write,[0,1]))
        self.assertEqual(sorted(results),[(200,False),(200,True)])
