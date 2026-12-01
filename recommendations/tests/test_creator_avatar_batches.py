"""Synthetic archives and memory storage; never contacts Bangumi or R2."""
from datetime import timedelta
import hashlib
import io
import json
from pathlib import Path
import tempfile
from unittest.mock import patch,Mock
import zipfile
from concurrent.futures import ThreadPoolExecutor
from django.test import TransactionTestCase
from django.db import connection,connections
from django.core.files.storage import InMemoryStorage
from django.core.files.base import ContentFile
from django.utils import timezone
from PIL import Image
from recommendations import creator_avatar_batches as batches
from recommendations.creator_avatar_source import AvatarArchive,plan,coverage
from recommendations.creator_avatar_http import AvatarHTTP,RateGate,AvatarError,derivative,retry_seconds
from recommendations.creator_models import CreatorProfile,CreatorProfileFetch,CreatorAvatarBatch,CreatorAvatarItem


class AvatarBatchTests(TransactionTestCase):
    def setUp(self):
        self.path=Path(tempfile.mkdtemp(prefix='avatar-synthetic-'))/f"dump-{(timezone.now()-timedelta(days=1)).strftime('%Y-%m-%d.%H%M%S')}Z.zip"
        rows=[{'id':i,'type':1 if i%2 else 2,'name':f'合成人物{i}','career':['seiyu'] if i%2 else ['producer'],
               'infobox':'','summary':'归档简介'} for i in range(1,5)]
        with zipfile.ZipFile(self.path,'w') as z:z.writestr('person.jsonlines','\n'.join(json.dumps(row) for row in rows))
        self.manifest=self.path.with_suffix('.manifest.json')
        self.manifest.write_text(json.dumps({'name':self.path.name,'digest':'sha256:'+hashlib.sha256(self.path.read_bytes()).hexdigest()}))
        self.addCleanup(self.path.unlink);self.addCleanup(self.manifest.unlink)
        self.source=AvatarArchive(self.path)
        self.storage=InMemoryStorage()

    def batch(self,limit=4):return batches.create(self.source,'archive',limit)[0]

    def claim(self,batch):
        token=batches.start(batch.pk,self.source)
        item,attempt=batches.claim(batch.items.first().pk,token)
        return token,item,attempt

    def test_archive_checksum_and_scope_manifest_are_immutable(self):
        ids,summary=plan(self.source,'archive',2)
        self.assertEqual(ids,[1,2]);self.assertEqual(summary['total'],4)
        batch=self.batch(2);self.assertEqual(list(batch.items.values_list('person_id',flat=True)),[1,2])
        source=Mock(name=self.source.name,sha256='wrong')
        with self.assertRaises(ValueError):batches.start(batch.pk,source)
        self.manifest.write_text(json.dumps({'name':self.path.name,'digest':'sha256:wrong'}))
        with self.assertRaises(ValueError):AvatarArchive(self.path)

    def test_active_lease_rejects_second_runner_and_expired_lease_resumes(self):
        batch=self.batch(1);token,item,attempt=self.claim(batch)
        with self.assertRaises(ValueError):batches.start(batch.pk,self.source)
        CreatorAvatarBatch.objects.filter(pk=batch.pk).update(lease_until=timezone.now()-timedelta(seconds=1))
        new=batches.start(batch.pk,self.source)
        self.assertNotEqual(token,new)
        self.assertFalse(batches.finish(item,token,attempt,self.source.raw(1),'saved',image_name='stale.webp'))
        self.assertFalse(CreatorProfile.objects.exists())

    def test_avatar_updates_preserve_newer_names_biographies_and_do_not_touch_private_facts(self):
        batch=self.batch(1);token,item,attempt=self.claim(batch)
        CreatorProfile.objects.create(person_id=1,person_type=1,name='较新名称',careers=['seiyu'],biography='较新简介',
            source_at=timezone.now(),source_reference='https://bgm.tv/person/1',source_digest='a'*64)
        self.assertTrue(batches.finish(item,token,attempt,self.source.raw(1),'saved',image_name='creators/1/hosted.webp',image_url='https://lain.bgm.tv/pic/crt/m/a.jpg'))
        row=CreatorProfile.objects.get()
        self.assertEqual((row.name,row.biography),('较新名称','较新简介'))
        self.assertEqual(row.image_name,'creators/1/hosted.webp')
        self.assertEqual(coverage(self.source,'archive')['hosted'],1)

    def test_old_attempt_cannot_bind_image_after_global_job_was_reclaimed(self):
        batch=self.batch(1);token,item,attempt=self.claim(batch)
        CreatorProfileFetch.objects.filter(pk=1).update(attempts=attempt+1)
        self.assertFalse(batches.finish(item,token,attempt,self.source.raw(1),'saved',image_name='stale.webp'))
        self.assertFalse(CreatorProfile.objects.exists())

    def test_an_avatar_added_during_io_is_preserved(self):
        batch=self.batch(1);token,item,attempt=self.claim(batch)
        CreatorProfile.objects.create(person_id=1,person_type=1,name='已有名称',careers=['seiyu'],image_name='manual-newer.webp',
            source_at=timezone.now(),source_reference='https://bgm.tv/person/1',source_digest='a'*64)
        self.assertTrue(batches.finish(item,token,attempt,self.source.raw(1),'saved',image_name='stale-upload.webp'))
        self.assertEqual(CreatorProfile.objects.get(pk=1).image_name,'manual-newer.webp')
        self.assertEqual(batch.items.get().status,'reused')
        self.assertEqual(CreatorProfileFetch.objects.get(pk=1).status,'saved')

    def test_different_batches_cannot_claim_the_same_person_simultaneously(self):
        if connection.vendor!='postgresql':self.skipTest('Row locking requires isolated PostgreSQL')
        first=self.batch(1);second=self.batch(1)
        tokens=[batches.start(row.pk,self.source) for row in (first,second)]
        ids=[row.items.first().pk for row in (first,second)]
        def claim(index):
            try:return batches.claim(ids[index],tokens[index]) is not None
            finally:connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(claim,(0,1)))
        self.assertEqual(sum(results),1)
        self.assertEqual(CreatorProfileFetch.objects.get(pk=1).attempts,1)

    def test_no_image_missing_invalid_and_retryable_failure_are_separate(self):
        batch=self.batch();token=batches.start(batch.pk,self.source)
        for item,state in zip(batch.items.all(),('no_image','not_found','invalid','failed')):
            item,attempt=batches.claim(item.pk,token)
            batches.finish(item,token,attempt,self.source.raw(item.person_id) if state=='no_image' else None,state,error='network' if state=='failed' else '')
        report=coverage(self.source,'archive')
        self.assertEqual((report['hosted'],report['no_image'],report['not_found'],report['failed']),(0,1,1,2))
        self.assertEqual(batches.status(batch.pk)['resolved'],3)
        self.assertTrue(CreatorProfile.objects.filter(pk=1,image_name='').exists())

    def test_terminal_failures_are_only_retried_explicitly(self):
        batch=self.batch(1)
        batch.items.update(status='failed',attempts=3)
        token=batches.start(batch.pk,self.source)
        self.assertIsNone(batches.claim(batch.items.first().pk,token))
        CreatorAvatarBatch.objects.filter(pk=batch.pk).update(lease_until=timezone.now()-timedelta(seconds=1))
        token=batches.start(batch.pk,self.source,retry_failed=True)
        self.assertIsNotNone(batches.claim(batch.items.first().pk,token))
        self.assertEqual(batch.items.get().attempts,4)

    def test_content_addressed_upload_reuses_existing_object(self):
        first,uploaded=batches.store_image(self.storage,1,ContentFile(b'valid synthetic payload',name='avatar.webp'))
        second,reused=batches.store_image(self.storage,1,ContentFile(b'valid synthetic payload',name='avatar.webp'))
        self.assertEqual(first,second);self.assertGreater(uploaded,0);self.assertEqual(reused,0)

    def test_transparent_logo_derivative_preserves_ratio_and_strips_large_dimensions(self):
        stream=io.BytesIO();Image.new('RGBA',(1000,500),(10,20,30,0)).save(stream,format='PNG')
        result=derivative(stream.getvalue(),2)
        with Image.open(result) as image:
            self.assertEqual(image.size,(512,256));self.assertEqual(image.mode,'RGBA')
            self.assertEqual(image.getpixel((0,0))[3],0)
        with self.assertRaises(AvatarError):derivative(b'not an image',1)

    def test_lookup_no_image_404_429_and_redirect_origin_validation(self):
        gate=RateGate(0);http=AvatarHTTP(gate)
        def response(code,location='',retry=None):
            r=Mock(status_code=code,headers={'Location':location,**({'Retry-After':retry} if retry else {})})
            r.__enter__=Mock(return_value=r);r.__exit__=Mock(return_value=False);return r
        for r,expected in [(response(302,'https://lain.bgm.tv/img/no_icon_subject.png'),'no_image'),(response(404),'not_found')]:
            with patch.object(http.session,'get',return_value=r):self.assertEqual(http.lookup(1)[0],expected)
        with patch.object(http.session,'get',return_value=response(302,'https://example.com/a.jpg')):
            with self.assertRaises(AvatarError):http.lookup(1)
        with patch.object(http.session,'get',return_value=response(429,retry='120')):
            with self.assertRaises(AvatarError) as caught:http.lookup(1)
            self.assertEqual((caught.exception.code,caught.exception.delay),('upstream_429',120))
        with self.assertRaises(AvatarError):gate.wait()
        http.close();self.assertEqual(retry_seconds('invalid'),60)

    def test_parallel_runner_checkpoints_progress_and_resume_does_no_network_for_completed_items(self):
        if connection.vendor!='postgresql':self.skipTest('Threaded writes require isolated PostgreSQL')
        batch=self.batch()
        class FakeHTTP:
            def __init__(self,gate):pass
            def lookup(self,pid):return ('no_image','') if pid%2 else ('image','https://lain.bgm.tv/pic/crt/m/test.png')
            def image(self,url,kind):return ContentFile(b'validated fixture',name='avatar.webp'),100
            def close(self):pass
        with patch.object(batches,'AvatarHTTP',FakeHTTP),patch.object(batches,'storage_backend',return_value=self.storage):
            result=batches.run(batch.pk,self.source,workers=3)
            self.assertEqual(result['status'],'complete');self.assertEqual(result['counts'],{'no_image':2,'saved':2})
            with patch.object(FakeHTTP,'lookup',side_effect=AssertionError('No duplicate download')):
                replay=batches.run(batch.pk,self.source,workers=3)
                self.assertEqual(replay['attempts'],4)

    def test_global_429_pauses_without_consuming_attempts_for_unstarted_items(self):
        if connection.vendor!='postgresql':self.skipTest('Threaded writes require isolated PostgreSQL')
        batch=self.batch()
        class LimitedHTTP:
            def __init__(self,gate):self.gate=gate
            def lookup(self,pid):self.gate.cooldown(120);raise AvatarError('upstream_429',120)
            def close(self):pass
        with patch.object(batches,'AvatarHTTP',LimitedHTTP),patch.object(batches,'storage_backend',return_value=self.storage):
            result=batches.run(batch.pk,self.source,workers=1)
        self.assertEqual(result['status'],'paused')
        self.assertEqual(result['attempts'],1)
        self.assertEqual(result['counts'],{'failed':1,'pending':3})
        with patch.object(batches,'AvatarHTTP',side_effect=AssertionError('Cooldown must survive a restart')):
            resumed=batches.run(batch.pk,self.source,workers=1,retry_failed=True)
        self.assertEqual(resumed['status'],'paused')
        self.assertEqual(resumed['attempts'],1)
        self.assertIsNotNone(resumed['next_retry_at'])
