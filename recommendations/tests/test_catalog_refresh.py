from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import tempfile
import zipfile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TransactionTestCase
from recommendations.models import RecommendationAnime
from recommendations.catalog_refresh import changes_for, digest, field_digest, apply_values


AT = datetime(2026, 12, 1, 21, 4, 31, tzinfo=timezone.utc)


class CatalogRefreshTests(TransactionTestCase):
    def setUp(self):
        self.anime = RecommendationAnime.objects.create(bangumi_id=876, title_zh='测试作品', title_jp='Original',
            score=9.2, tags='日常,治愈', season='2024-04', status_type='TV', nsfw=False,
            synopsis='旧简介', cover_url='https://media.example.test/hosted.webp', rating_count=200)
        RecommendationAnime.objects.filter(pk=self.anime.pk).update(updated_at=AT-timedelta(days=30))
        self.anime.refresh_from_db()

    def row(self):
        row = self.anime.__dict__.copy()
        row['synopsis_hash'] = field_digest('synopsis', self.anime.synopsis)
        return row

    def candidate(self, **values):
        return {**self.row(), 'score': 9.1, 'rating_count': 500, 'source_rank': 1,
                'source_release': '2024-04-03', 'tags': '日本,治愈,日常', 'synopsis': '新简介', **values}

    def test_existing_features_and_hosted_cover_survive_source_refresh(self):
        entry = changes_for(self.row(), self.candidate(tags='校园,恋爱'), AT, 'archive')
        self.assertNotIn('tags', entry['changes'])
        self.assertEqual(entry['pending']['tags'], 'recommendation_features_review_required')
        self.assertEqual(entry['review']['tags'], {'before':'日常,治愈','proposed':'校园,恋爱'})
        fields = apply_values(self.anime, entry)
        RecommendationAnime.objects.bulk_update([self.anime], sorted(fields))
        self.anime.refresh_from_db()
        self.assertEqual((self.anime.score, self.anime.rating_count, self.anime.synopsis), (9.1, 500, '新简介'))
        self.assertEqual(self.anime.tags, '日常,治愈')
        self.assertEqual(self.anime.discovery_topics, '|恋爱|校园|')
        self.assertEqual(self.anime.cover_url, 'https://media.example.test/hosted.webp')
        self.anime.save(update_fields=['score'])
        self.anime.refresh_from_db()
        self.assertEqual(self.anime.discovery_topics, '|恋爱|校园|')

    def test_newer_rating_observation_protects_entire_rating_group(self):
        row = self.row()
        row['source_observations'] = {'score': {'at': (AT+timedelta(days=1)).isoformat(), 'hash': digest(row['score'])}}
        entry = changes_for(row, self.candidate(), AT, 'archive')
        self.assertFalse({'score','rating_count','source_rank'} & entry['changes'].keys())

    def test_unknown_freshness_and_identity_change_remain_pending(self):
        row = self.row(); row['updated_at'] = AT+timedelta(days=1)
        entry = changes_for(row, self.candidate(title_zh='另一部作品'), AT, 'archive')
        self.assertFalse(entry['changes'])
        self.assertEqual(entry['pending']['title_zh'], 'identity_review_required')

    def test_field_changes_after_preview_stop_publication(self):
        entry = changes_for(self.row(), self.candidate(), AT, 'archive')
        self.anime.score = 8
        with self.assertRaises(ValueError):
            apply_values(self.anime, entry)

    def test_unknown_source_type_does_not_replace_a_known_type_or_create_identity_work(self):
        entry = changes_for(self.row(), self.candidate(status_type='未知'), AT, 'archive')
        self.assertNotIn('status_type', entry['changes'])
        self.assertNotIn('status_type', entry['pending'])

    def test_archive_plan_backup_apply_replay_and_tamper_guards(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); archive = root/'dump-2026-12-01.210431Z.zip'
            raw = {'id':876,'type':2,'name':'Original','name_cn':'测试作品','platform':1,'date':'2024-04-03',
                   'score':9.1,'score_details':{str(i):50 for i in range(1,11)},'tags':['日常','治愈'],'nsfw':False,'summary':'新简介'}
            with zipfile.ZipFile(archive,'w') as output:
                output.writestr('subject.jsonlines',json.dumps(raw)+'\n')
            sha = hashlib.sha256(archive.read_bytes()).hexdigest()
            plan=root/'plan.json'
            # TestCase wraps the DB; SQLite still enforces query_only preview.
            call_command('refresh_catalog_archive',archive=archive,sha256=sha,plan=plan,stdout=io.StringIO())
            self.anime.refresh_from_db(); self.assertEqual(self.anime.score,9.2)
            body=json.loads(plan.read_text(encoding='utf-8'))
            for run in (1,2):
                call_command('refresh_catalog_archive',archive=archive,sha256=sha,apply_plan=plan,
                    expected_plan=body['fingerprint'],receipt=root/f'receipt{run}.json',backup=root/f'backup{run}.jsonl',stdout=io.StringIO())
            self.anime.refresh_from_db(); self.assertEqual(self.anime.score,9.1)
            self.assertEqual(json.loads((root/'receipt2.json').read_text())['batches'][0]['replayed'],1)
            self.assertEqual(json.loads((root/'backup1.jsonl').read_text(encoding='utf-8').splitlines()[0])['score'],9.2)
            body['entries'][0]['changes']['score']['after']=10
            plan.write_text(json.dumps(body),encoding='utf-8')
            with self.assertRaises(CommandError):
                call_command('refresh_catalog_archive',archive=archive,sha256=sha,apply_plan=plan,
                    expected_plan=body['fingerprint'],receipt=root/'bad.json',backup=root/'bad.jsonl',stdout=io.StringIO())
