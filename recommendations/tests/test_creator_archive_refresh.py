from datetime import datetime, timedelta, timezone
import io
import json
from django.core.management import call_command
from django.test import TransactionTestCase
from recommendations.creator_models import CreatorProfile
from .test_credits_source import CreditsArchiveFixture


class CreatorArchiveRefreshTests(TransactionTestCase):
    def test_existing_profiles_refresh_without_images_and_newer_api_is_preserved(self):
        fixture=CreditsArchiveFixture()
        try:
            at=datetime(2026,10,20,tzinfo=timezone.utc)
            for person,kind in ((101,1),(201,2)):
                CreatorProfile.objects.create(person_id=person,person_type=kind,name='旧名字',aliases=['已有别名'],careers=[],
                    biography='原有简介',image_name=f'creators/{person}/hosted.webp',source_reference=f'https://bgm.tv/person/{person}',
                    source_at=at+(timedelta(days=1) if person==101 else -timedelta(days=1)),source_digest='old')
            sha=fixture.archive(); root=fixture.folder
            call_command('refresh_creator_archive',archive=fixture.path,sha256=sha,plan=root/'plan.json',stdout=io.StringIO())
            plan=json.loads((root/'plan.json').read_text(encoding='utf-8'))
            self.assertEqual(plan['counts']['newer_or_same_source'],1)
            self.assertEqual(len(plan['entries']),1)
            for run in (1,2):
                call_command('refresh_creator_archive',archive=fixture.path,sha256=sha,apply_plan=root/'plan.json',expected_plan=plan['fingerprint'],
                    backup=root/f'backup{run}.jsonl',receipt=root/f'receipt{run}.json',stdout=io.StringIO())
            old=CreatorProfile.objects.get(pk=101);updated=CreatorProfile.objects.get(pk=201)
            self.assertEqual(old.name,'旧名字')
            self.assertEqual(updated.name,'合成公司')
            self.assertEqual(updated.biography,'原有简介')
            self.assertEqual(updated.image_name,'creators/201/hosted.webp')
            self.assertEqual(json.loads((root/'receipt2.json').read_text())['replayed'],1)
        finally:
            # Each generated fixture artifact is removed via one explicit path.
            for filename in ('plan.json','backup1.jsonl','backup2.jsonl','receipt1.json','receipt2.json'):
                (fixture.folder/filename).unlink(missing_ok=True)
            fixture.close()
