import hashlib
import io
import json
from pathlib import Path
import tempfile
import zipfile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TransactionTestCase,SimpleTestCase
from recommendations.models import RecommendationAnime
from recommendations import engine
from recommendations.content_scope import candidate_catalog, catalog_for_scope
from recommendations.discovery_views import public_catalog,summarize
from recommendations.season_preflight import assess_calendar


class AdmissionTests(TransactionTestCase):
    def test_fixed_create_only_admission_does_not_expand_recommendations_and_replays(self):
        folder=Path(tempfile.mkdtemp(prefix='season-c1-'))
        archive=folder/'dump-2026-12-01.210431Z.zip';baseline=folder/'baseline.jsonl'
        plan=folder/'plan.json';receipt=folder/'receipt.json';replay=folder/'replay.json';bad=folder/'bad.json'
        old=RecommendationAnime.objects.create(bangumi_id=1,title_zh='Original',tags='日常',nsfw=False)
        before=list(RecommendationAnime.objects.values())
        baseline.write_text(json.dumps({'bangumi_id':1})+'\n',encoding='utf-8')
        raw=[{'id':i,'type':2,'name':f'作品{i}','date':'2026-10-01','platform':1,'tags':['日常','日本'],'nsfw':False,'summary':'<b>简介</b>'} for i in (1,2)]
        with zipfile.ZipFile(archive,'w') as output:output.writestr('subject.jsonlines','\n'.join(json.dumps(r) for r in raw))
        options=dict(archive=archive,sha256=hashlib.sha256(archive.read_bytes()).hexdigest(),baseline_catalog=baseline,
                     baseline_sha256=hashlib.sha256(baseline.read_bytes()).hexdigest(),expected_count=1,stdout=io.StringIO())
        try:
            call_command('admit_archive_catalog',plan=plan,**options)
            self.assertEqual(RecommendationAnime.objects.count(),1)
            body=json.loads(plan.read_text(encoding='utf-8'))
            call_command('admit_archive_catalog',apply_plan=plan,expected_plan=body['fingerprint'],receipt=receipt,**options)
            new=RecommendationAnime.objects.get(bangumi_id=2)
            self.assertFalse(new.recommendation_eligible);self.assertEqual(new.tags,'')
            self.assertIn('日常',new.public_source_tags);self.assertEqual(new.discovery_topics,'|日常|')
            self.assertEqual(new.synopsis,'简介')
            self.assertTrue(public_catalog().filter(pk=new.pk).exists())
            self.assertFalse(summarize(new)['can_explore'])
            self.assertTrue(catalog_for_scope().filter(pk=new.pk).exists())
            self.assertFalse(candidate_catalog({}).filter(pk=new.pk).exists())
            self.assertFalse(engine.safe_catalog().filter(pk=new.pk).exists())
            self.assertEqual(before,list(RecommendationAnime.objects.filter(pk=old.pk).values()))
            call_command('admit_archive_catalog',apply_plan=plan,expected_plan=body['fingerprint'],receipt=replay,**options)
            self.assertEqual(json.loads(replay.read_text())['verified_replayed'],1)
            RecommendationAnime.objects.filter(pk=new.pk).update(title_zh='Concurrent change')
            with self.assertRaises(CommandError):call_command('admit_archive_catalog',apply_plan=plan,expected_plan=body['fingerprint'],receipt=bad,**options)
            self.assertEqual(RecommendationAnime.objects.get(pk=new.pk).title_zh,'Concurrent change')
        finally:
            archive.unlink(missing_ok=True);baseline.unlink(missing_ok=True);plan.unlink(missing_ok=True)
            receipt.unlink(missing_ok=True);replay.unlink(missing_ok=True);bad.unlink(missing_ok=True);folder.rmdir()


class CalendarTests(SimpleTestCase):
    def test_conflicting_weekdays_unknowns_and_precision_remain_explicit(self):
        catalog=[{'bangumi_id':1,'nsfw':False,'discovery_year':2026,'discovery_month':10,'discovery_type':'TV','discovery_regions':'|日本|'}]
        payload=[{'weekday':{'id':1},'items':[{'id':1,'type':2},{'id':2,'type':2}]},
                 {'weekday':{'id':2},'items':[{'id':1,'type':2}]}]
        result=assess_calendar(payload,catalog,2026,10)
        self.assertEqual(result['calendar_conflicting_ids'],[1]);self.assertEqual(result['calendar_missing_catalog'],[2])
        self.assertEqual(result['usable_source_weekdays'],[])
        self.assertFalse(result['precise_schedule_ready']);self.assertIsNone(result['confirmed_cross_season_count'])
        self.assertEqual(result['public_japan_tv_web_season_count'],1)
