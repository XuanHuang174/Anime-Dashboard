"""Loopback-only image persistence QA. No external downloads or cloud uploads."""
import base64
import json
import os
import runpy
import sys
from pathlib import Path
from unittest.mock import patch

root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root))
os.environ['DJANGO_SETTINGS_MODULE']='config.journal_polish_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.core.files.base import ContentFile
from django.core.management import call_command
from anime.models import JournalImportPlan,UserAnimeRecord
from anime.import_plans import comparison,context
assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'watch-history-a3.sqlite3'
settings.MEDIA_ROOT=root/'.tools'/'journal-posters-media'
settings.MEDIA_URL='/media/'
runpy.run_path(str(root/'scripts'/'seed-import-f3-e2e.py'))
fixture=json.loads((root/'.tools'/'import-f3-fixture.json').read_text(encoding='utf-8'))
plan=JournalImportPlan.objects.get(pk=fixture['plan_id'],user_id=fixture['user_id'])
records=list(UserAnimeRecord.objects.filter(user=plan.user).select_related('anime').order_by('pk'))
def image_url(sid):return f'https://lain.bgm.tv/pic/cover/l/poster-{sid}.png'
for record in records[:2]:
    record.private_poster_url=image_url(record.anime.bgm_id);record.save(update_fields=['private_poster_url'])
png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')
records[2].private_poster_image.save('synthetic-custom.png',ContentFile(png),save=True)
records[3].private_poster_url='https://media.xh-anime.com/synthetic-existing.png';records[3].save(update_fields=['private_poster_url'])
sources=[];private,identities=context(plan.user)
for item in plan.items.exclude(kind='failed'):
    item.source['values']['poster_url']=image_url(item.subject_id)
    item.record,item.kind,item.comparison,item.binding=comparison(plan.user,plan.source_uid,item.source,private,identities)
    item.save();sources.append(item.source)
plan.revision+=1;plan.save(update_fields=['revision'])
collections=[{'subject_id':r['subject_id'],'subject':{'id':r['subject_id'],'eps':r['values'].get('total_eps',0)},'type':r.get('collection_type',3),
    'ep_status':r['values'].get('watched_eps',0),'rate':r['values'].get('personal_score') or 0,'comment':r['values'].get('review',''),'tags':r['values'].get('base_tags',[])} for r in sources]
details={r['subject_id']:{**r['values'],'bangumi_id':r['subject_id']} for r in sources}
attempts={};fail_url=image_url(records[1].anime.bgm_id)
def download(url):
    attempts[url]=attempts.get(url,0)+1
    if url==fail_url and attempts[url]==1:return None
    return ContentFile(png,name='synthetic.png')
fixture.update(legacy_ids=[r.pk for r in records[:2]],custom_id=records[2].pk,custom_key=records[2].private_poster_image.name,
    hosted_id=records[3].pk,new_count=sum(i.kind=='new' for i in plan.items.all()))
(root/'.tools'/'journal-posters-fixture.json').write_text(json.dumps(fixture),encoding='utf-8')
def page(uid,offset,limit):
    if uid!='synthetic-f3':raise ValueError('Only synthetic source allowed')
    return {'total':len(collections),'data':collections[offset:offset+limit]}
with patch('anime.import_plans.MetadataScraper.get_user_anime_collections',side_effect=page),patch('anime.import_plans.MetadataScraper.get_bangumi_details',side_effect=lambda sid:details[sid]),patch('anime.journal_posters.download',side_effect=download):
    call_command('runserver','127.0.0.1:8000',use_reloader=False)
