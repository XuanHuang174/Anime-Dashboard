"""Loopback-only isolated server with a synthetic Bangumi upstream."""
import json
import os
import sys
from pathlib import Path
from unittest.mock import patch
root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root))
os.environ['DJANGO_SETTINGS_MODULE']='config.journal_polish_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.core.management import call_command
from anime.models import JournalImportPlan
from anime.utils.scraper import MetadataScraperError
assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'watch-history-a3.sqlite3'
fixture=json.loads((root/'.tools'/'import-f3-fixture.json').read_text(encoding='utf-8'))
plan=JournalImportPlan.objects.get(pk=fixture['plan_id'],user_id=fixture['user_id'])
sources=[row.source for row in plan.items.all() if row.source]
collections=[{'subject_id':row['subject_id'],'subject':{'id':row['subject_id'],'eps':row['values'].get('total_eps',0)},'type':row.get('collection_type',3),
    'ep_status':row['values'].get('watched_eps',0),'rate':row['values'].get('personal_score') or 0,'comment':row['values'].get('review',''),'tags':row['values'].get('base_tags',[])} for row in sources]
details={row['subject_id']:{**row['values'],'bangumi_id':row['subject_id']} for row in sources}
def page(uid,offset,limit):
    if uid!='synthetic-f3':raise MetadataScraperError('Only synthetic upstream allowed')
    return {'total':len(collections),'data':collections[offset:offset+limit]}
with patch('anime.import_plans.MetadataScraper.get_user_anime_collections',side_effect=page),patch('anime.import_plans.MetadataScraper.get_bangumi_details',side_effect=lambda sid:details[sid]):
    call_command('runserver','127.0.0.1:8000',use_reloader=False)
