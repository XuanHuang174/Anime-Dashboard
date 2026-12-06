"""Local synthetic F2 source publication and owners. No real services or deletes."""
import os,sys,json
from pathlib import Path
from datetime import timedelta,timezone as utc
from uuid import uuid4
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root));os.environ['DJANGO_SETTINGS_MODULE']='config.airing_f2e_settings'
import django
django.setup()
from django.conf import settings
from django.contrib.auth import get_user_model
from django.utils import timezone
from zoneinfo import ZoneInfo
from rest_framework_simplejwt.tokens import RefreshToken
from recommendations.models import RecommendationAnime
from recommendations.airing_sources import VERSION
from recommendations.airing_schedule import build_schedule,publish_schedule,CATALOG_FIELDS
from recommendations.catalog_refresh import digest
from recommendations.airing_models import AiringState
from recommendations.season_calendar import snapshot_body,publish_calendar
from anime.models import Anime,UserAnimeRecord,WatchPlan,WatchPlanQueue
assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'airing-f2.sqlite3'
now=timezone.now();future=(now+timedelta(hours=2)).replace(second=0,microsecond=0)
day=future.astimezone(ZoneInfo('Asia/Shanghai')).date();year=day.year;q=(day.month-1)//3*3+1
events=[];titles=[];items=[]
for n in range(1,36):
    identity=1902800000+n;title=f'F2 Original {n}'
    RecommendationAnime.objects.update_or_create(bangumi_id=identity,defaults={'title_zh':f'F2 合成作品 {n:02d}','title_jp':title,'nsfw':False,'season':f'{year}-{q:02d}',
        'status_type':'TV','source_release':f'{year}-{q:02d}-01','discovery_regions':'|日本|','discovery_metadata_version':1,
        'recommendation_eligible':True,'cover_url':f'https://media.example.test/covers/{identity}.jpg','tags':'日常,音乐','rating_count':1000,'synopsis':'合成作品的简介。'*50})
    titles.append({'TID':str(n),'Title':title,'FirstYear':str(year),'FirstMonth':str(q),'Cat':'1'})
    items.append({'title':title,'lang':'ja','type':'tv','begin':f'{year}-{q:02d}-01T00:00:00Z',
                  'broadcast':f'R/{future.isoformat()}/P7D' if n==33 else '', 'sites':[{'site':'bangumi','id':str(identity)}]})
    if n>32:continue
    value={'pid':n,'tid':n,'channel':19,'episode':8,'start':future.isoformat(),'end':(future+timedelta(minutes=30)).isoformat(),
        'revision':1,'deleted':n==31,'rerun':False,'flags':0,'offset':300 if n==1 else 0,'warning':'1' if n==1 else '0','last_update':now.isoformat()}
    events.append(value)
    if n==1:events.append(value|{'pid':101,'channel':20,'start':(future+timedelta(minutes=30)).isoformat(),'end':(future+timedelta(hours=1)).isoformat()})
    if n==32:events.append(value|{'pid':132,'start':(future+timedelta(minutes=15)).isoformat(),'end':(future+timedelta(minutes=45)).isoformat()})
body={'version':VERSION,'observed_at':now.isoformat(),'window':[(now-timedelta(days=7)).isoformat(),(now+timedelta(days=35)).isoformat()],
      'mode':'full','parent':None,'receipts':[],'programmes':events,'invalid_programmes':[],'titles':titles,
      'channels':[{'ChID':'19','ChName':'TOKYO MX'},{'ChID':'20','ChName':'AT-X'}],'bangumi_data':items,'platform_meta':{}}
source={'id':digest(body),**body}
rows=lambda:list(RecommendationAnime.objects.values(*CATALOG_FIELDS))
publication=build_schedule(source,rows(),{'19':'TOKYO MX','20':'AT-X'},year=year,quarter=q)
revision=AiringState.objects.filter(pk=1).values_list('revision',flat=True).first() or 0
publish_schedule(publication,expected_revision=revision,catalog_rows=rows)
weekly=[{'weekday':{'id':n},'items':[{'id':1902800034,'type':2,'air_weekday':n}] if n==day.isoweekday() else []} for n in range(1,8)]
publish_calendar(snapshot_body(weekly,digest(weekly),now))
users={};records={}
for kind in ('owner','other'):
    user=get_user_model().objects.create_user('airing-f2-'+kind+'-'+uuid4().hex[:8]);token=RefreshToken.for_user(user)
    users[kind]={'id':user.pk,'access':str(token.access_token),'refresh':str(token)}
    queue=WatchPlanQueue.objects.create(user=user)
    for n in ((1,2) if kind=='owner' else (3,)):
        work=RecommendationAnime.objects.get(bangumi_id=1902800000+n)
        anime,_=Anime.objects.get_or_create(bgm_id=work.bangumi_id,defaults={'chinese_title':work.title_zh,'japanese_title':work.title_jp,'airing_period':work.season})
        record=UserAnimeRecord.objects.create(user=user,anime=anime,watch_status='watching',personal_score='9.3',review='F2 私人长评必须保留',watched_eps=2,total_eps=12)
        records[kind+str(n)]=record.pk
        WatchPlan.objects.create(record=record,queue=queue,purpose='continue',planned_for=day.isoformat() if n==1 else '',note='F2 私人计划备注不能出现在日历')
(root/'.tools'/'airing-f2-fixture.json').write_text(json.dumps({'users':users,'records':records,'date':day.isoformat(),'future':future.isoformat(),'year':year,'quarter':q}),encoding='utf-8')
print('F2 synthetic source and fresh owners ready; credentials remain in ignored .tools.')
