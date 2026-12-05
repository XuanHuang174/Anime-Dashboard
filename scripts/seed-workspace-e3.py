"""Isolated E3 synthetic catalog, receipts, owners and source publications."""
import os,sys,json,hashlib,zipfile
from pathlib import Path
from uuid import uuid4
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root));os.environ['DJANGO_SETTINGS_MODULE']='config.workspace_e3e_settings'
import django
django.setup()
from django.conf import settings
from django.utils import timezone
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken
from recommendations.models import RecommendationAnime
from recommendations.ranking_sources import build_snapshot,publish_snapshot
from recommendations.season_calendar import snapshot_body,publish_calendar
from anime.models import Anime,UserAnimeRecord
assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'workspace-e3.sqlite3'
today=timezone.localdate();year=today.year;quarter=(today.month-1)//3*3+1
raw=[];groups={n:[] for n in range(1,8)}
for n in range(1,37):
    identity=1902700000+n
    work,_=RecommendationAnime.objects.update_or_create(bangumi_id=identity,defaults=dict(title_zh=f'E3 合成作品 {n:02d}',title_jp=f'E3 Original {n}',
        nsfw=False,season=f'{year}-{quarter:02d}',source_release=f'{year}-{quarter:02d}-01',status_type='TV',tags='日常,音乐',score=8+(n%10)/10,
        rating_count=1000,collection_count=9000-n,discovery_regions='|日本|',discovery_metadata_version=1,
        recommendation_eligible=True,cover_url=f'https://media.example.test/covers/{identity}.jpg',synopsis='这是隔离合成作品简介。'*20))
    raw.append({'id':identity,'type':2,'score':work.score,'rating':{'total':1000},'favorite':{'wish':work.collection_count,'done':0,'doing':0,'on_hold':0,'dropped':0}})
    groups[n%7+1].append({'id':identity,'type':2,'air_weekday':n%7+1})
folder=root/'.tools'/'e3-fixtures';folder.mkdir(exist_ok=True)
archive=folder/'dump-2026-12-01.210431Z.zip'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as out:out.writestr('subject.jsonlines','\n'.join(json.dumps(r) for r in raw))
publish_snapshot(build_snapshot(archive,hashlib.sha256(archive.read_bytes()).hexdigest(),timezone.now()))
calendar=[{'weekday':{'id':n},'items':items} for n,items in groups.items()]
publish_calendar(snapshot_body(calendar,hashlib.sha256(json.dumps(calendar).encode()).hexdigest(),timezone.now()))
users={}
for name in ('owner','other','staff'):
    user=get_user_model().objects.create_user('workspace-e3-'+name+'-'+uuid4().hex[:8],is_staff=name=='staff',is_superuser=name=='staff')
    token=RefreshToken.for_user(user);users[name]={'id':user.pk,'username':user.username,'access':str(token.access_token),'refresh':str(token)}
owner=get_user_model().objects.get(pk=users['owner']['id']);records={}
for n,status in ((1,'completed'),(2,'watching'),(3,'on_hold')):
    work=RecommendationAnime.objects.get(bangumi_id=1902700000+n)
    a,_=Anime.objects.get_or_create(bgm_id=work.bangumi_id,defaults={'chinese_title':work.title_zh,'japanese_title':work.title_jp,'airing_period':work.season})
    r=UserAnimeRecord.objects.create(user=owner,anime=a,watch_status=status,personal_score='9.3',review='E3 必须保留的私人长评',watched_eps=2,total_eps=12)
    records[str(n)]=r.pk
(root/'.tools'/'workspace-e3-fixture.json').write_text(json.dumps({'users':users,'records':records,'year':year,'quarter':quarter}),encoding='utf-8')
print('E3 isolated synthetic catalog, sources and fresh accounts ready; credentials stay in ignored .tools.')
