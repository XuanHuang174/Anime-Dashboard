from datetime import timedelta
from unittest.mock import patch
from django.test import TestCase
from django.utils import timezone
from django.core.files.base import ContentFile
from django.core.files.storage import InMemoryStorage
from recommendations import creator_acquisition as acquisition, creator_profiles as profiles
from recommendations.creator_models import CreatorProfile, CreatorProfileFetch


class CreatorAcquisitionTests(TestCase):
    def raw(self):
        return {'id':201,'name':'合成公司','type':2,'career':['producer'],'summary':'<b>简介</b>',
                'infobox':[{'key':'别名','value':[{'v':'公司别名'}]}],
                'images':{'large':'https://lain.bgm.tv/pic/crt/l/test.png'}}

    def test_identity_and_default_images_never_become_hosted_avatars(self):
        with self.assertRaises(ValueError):acquisition.project(self.raw(),202)
        raw=self.raw();raw['images']={'large':'https://lain.bgm.tv/img/no_icon_subject.png'}
        self.assertEqual(acquisition.project(raw,201)['image_url'],'')
        raw['images']=None
        self.assertEqual(acquisition.project(raw,201)['image_url'],'')

    def test_ingestion_hosts_images_and_repeated_identical_facts_keep_revision(self):
        storage=InMemoryStorage()
        with patch.object(acquisition,'fetch',return_value=acquisition.project(self.raw(),201)),patch.object(profiles,'storage_backend',return_value=storage),patch.object(profiles,'download',side_effect=lambda _:ContentFile(b'png','avatar.png')):
            result=acquisition.acquire(201)
            self.assertEqual(result['fetch_status'],'saved')
            row=CreatorProfile.objects.get();self.assertTrue(storage.exists(row.image_name))
            revision=row.revision;name=row.image_name
            self.assertEqual(acquisition.acquire(201)['status'],'deferred')
            acquisition.acquire(201,force=True)
            row.refresh_from_db();self.assertEqual((row.revision,row.image_name),(revision,name))
        self.assertEqual(row.source_reference,'https://bgm.tv/person/201')

    def test_failures_are_retryable_and_keep_previously_hosted_images(self):
        raw=acquisition.project(self.raw(),201)
        profiles.publish(raw,timezone.now()-timedelta(days=1))
        CreatorProfile.objects.update(image_name='creators/old.png')
        with patch.object(acquisition,'fetch',return_value=raw),patch.object(profiles,'download',side_effect=OSError('offline')):
            self.assertEqual(acquisition.acquire(201)['fetch_status'],'failed')
        self.assertEqual(CreatorProfile.objects.get().image_name,'creators/old.png')
        self.assertGreater(CreatorProfileFetch.objects.get().retry_at,timezone.now())
        self.assertEqual(acquisition.candidates(20,[201]),[])
        with patch.object(acquisition,'fetch',side_effect=TimeoutError('secret must not be logged')):
            self.assertEqual(acquisition.acquire(201,force=True)['error_type'],'TimeoutError')
