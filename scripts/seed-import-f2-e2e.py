"""F2 isolated browser fixtures; upstream snapshot creation is synthetic."""
import json
import os
import sys
from pathlib import Path
from uuid import uuid4
from unittest.mock import patch

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
os.environ['DJANGO_SETTINGS_MODULE']='config.journal_polish_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import AccessToken
from anime.models import Anime,UserAnimeRecord
from anime.import_plans import create_plan,scan_plan

assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'watch-history-a3.sqlite3'
user=get_user_model().objects.create_user(f'import-f2-{uuid4().hex[:10]}')
tag=uuid4().hex[:8]
records=[]
for n in range(21):
    anime=Anime.objects.create(bgm_id=1700000000+user.pk*100+n,chinese_title=f'F2 {tag} 作品 {n:02}',japanese_title=f'F2 Synthetic {tag} {n:02}',airing_period='2026-01',studio='公共制作公司',is_active=False)
    records.append(UserAnimeRecord.objects.create(user=user,anime=anime,watch_status='watching',watched_eps=3,total_eps=12,personal_score='9.5',review=f'私人长评 {n:02}',custom_tags=['私人标记']))
sid=1700000000+user.pk*100
collections=[{'subject_id':sid+n,'subject':{'id':sid+n,'name_cn':f'F2 {tag} 作品 {n:02}','name':f'F2 Synthetic {tag} {n:02}','eps':12},'type':3,'ep_status':4,'rate':8,'comment':'' if n==0 else f'来源评价 {n:02}','tags':['日常']} for n in range(23)]
# One item fails validation; another cannot be safely matched by source identity.
collections[22]['tags']=['过长标签'*20]
records[20].private_chinese_title='F2 同名待核对';records[20].save(update_fields=['private_chinese_title'])
collections[20]['subject_id']=sid+80;collections[20]['subject']['id']=sid+80
def details(identity):
    n=identity-sid
    return {'bangumi_id':identity,'chinese_title':'F2 同名待核对' if n==80 else f'F2 {tag} 作品 {n:02}','japanese_title':f'F2 Synthetic {tag} {n:02}','airing_period':'2026-01','studio':'来源制作公司','episodes':'12','description':'完整来源剧情','poster_url':''}
with patch('anime.import_plans.MetadataScraper.get_user_anime_collections',side_effect=lambda uid,offset,limit:{'total':len(collections),'data':collections[offset:offset+limit]}),patch('anime.import_plans.MetadataScraper.get_bangumi_details',side_effect=details):
    plan=create_plan(user,{'uid':'synthetic-f2','request_id':str(uuid4())})
    for cursor in range(len(collections)):plan=scan_plan(user,plan['id'],{'cursor':cursor})
fixture={'username':user.username,'token':str(AccessToken.for_user(user)),'user_id':user.pk,'plan_id':plan['id'],'first_id':records[0].pk,'first_title':records[0].private_chinese_title,'last_id':records[19].pk,'last_title':records[19].private_chinese_title}
(root/'.tools'/'import-f2-fixture.json').write_text(json.dumps(fixture),encoding='utf-8')
print('F2 synthetic fixtures ready; private credentials stay in ignored .tools.')
