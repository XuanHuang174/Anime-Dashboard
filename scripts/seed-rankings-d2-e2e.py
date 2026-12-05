"""Build an explicitly synthetic D2 source; never use production settings."""
import os,sys,json,hashlib,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
os.environ['DJANGO_SETTINGS_MODULE']='config.rankings_e2e_settings'
import django
django.setup()
from django.db import connection
from django.utils import timezone
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken
from recommendations.models import RecommendationAnime
from recommendations.ranking_sources import build_snapshot,publish_snapshot
assert Path(connection.settings_dict['NAME']).resolve()==ROOT/'.tools/rankings-d2.sqlite3'
raw=[]
for i in range(1,133):
    identity=1902600000+i
    values={'title_zh':f'D2 合成作品 {i:03d}'+(' 很长的作品名字用于检查窄屏换行'*4 if i==1 else ''),'title_jp':f'D2 Original {i}',
        'score':0 if i==131 else 6+(i%40)/10,'rating_count':0 if i==131 else 100+i*60,'collection_count':20000-i*80,
        'season':f'{2020+i%6}-04','source_release':f'{2020+i%6}-04-03','status_type':'TV','nsfw':False,
        'tags':'日常,音乐' if i%2 else '奇幻,冒险','discovery_regions':'|日本|','discovery_metadata_version':1,
        'recommendation_eligible':False,'cover_url':f'https://media.example.test/covers/{identity}.jpg','synopsis':'D2 隔离合成作品简介。'*12}
    if i==132:values.update(source_release='2027-01-01',season='2027-01',score=8)
    RecommendationAnime.objects.update_or_create(bangumi_id=identity,defaults=values)
    raw.append({'id':identity,'type':2,'score':values['score'],'rating':{'total':values['rating_count']},'favorite':{'wish':values['collection_count'],'done':0,'doing':0,'on_hold':0,'dropped':0}})
folder=ROOT/'.tools/rankings-d2-fixtures';folder.mkdir(parents=True,exist_ok=True)
archive=folder/'dump-2026-12-01.210431Z.zip'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as out:out.writestr('subject.jsonlines','\n'.join(json.dumps(r) for r in raw))
publish_snapshot(build_snapshot(archive,hashlib.sha256(archive.read_bytes()).hexdigest(),timezone.now()))
user,_=get_user_model().objects.get_or_create(username='D2SyntheticReader',defaults={'email':'d2@example.test'})
user.set_password('synthetic-d2-only-7c');user.save()
token=RefreshToken.for_user(user)
(folder/'session.json').write_text(json.dumps({'access':str(token.access_token),'refresh':str(token)}),encoding='utf-8')
print('D2 isolated synthetic catalog and ranking source ready.')
