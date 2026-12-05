"""Fresh local synthetic accounts only; never resets or deletes an existing DB."""
import json
import os
import sys
from pathlib import Path
from uuid import uuid4
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
os.environ['DJANGO_SETTINGS_MODULE']='config.quick_pick_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import AccessToken
from anime.models import Anime,UserAnimeRecord,WatchPlanQueue
from anime.watch_plans import command
from recommendations.models import RecommendationAnime
assert Path(settings.DATABASES['default']['NAME']).resolve()==root/'.tools'/'quick-pick-e2.sqlite3'
user=get_user_model().objects.create_user('quick-pick-e2-'+uuid4().hex[:10])
other=get_user_model().objects.create_user('quick-pick-e2-other-'+uuid4().hex[:10])
for index in range(8):
    RecommendationAnime.objects.get_or_create(bangumi_id=690001+index,defaults=dict(title_zh=f'E2 公共候选 {index+1}',
        nsfw=False,score=8,season='2020-4',status_type='TV' if index<4 else 'Movie',
        tags='日常' if index<4 else '科幻',source_release='2020-04-03',rating_count=1000,
        discovery_regions='|日本|',discovery_metadata_version=1))
records=[]
for index in range(3):
    a,_=Anime.objects.get_or_create(chinese_title=f'E2 本人想看 {index+1}',airing_period='2020-4',defaults={'base_tags':['日常'],'bgm_id':690001 if index==0 else None})
    r=UserAnimeRecord.objects.create(user=user,anime=a,watch_status='plan',review='私人长评不进入选片',total_eps=12)
    records.append(r.pk)
    if index==0:command(user,r.pk,{'action':'enroll','version':0,'operation_id':str(uuid4()),'planned_for':'2030-02-03'})
a,_=Anime.objects.get_or_create(chinese_title='E2 另一账号私密想看',airing_period='2020-4')
UserAnimeRecord.objects.create(user=other,anime=a,watch_status='plan')
fixture={'username':user.username,'user_id':user.pk,'token':str(AccessToken.for_user(user)),
    'other_token':str(AccessToken.for_user(other)),'records':records}
(root/'.tools'/'quick-pick-e2-fixture.json').write_text(json.dumps(fixture),encoding='utf-8')
print('Fresh E2 synthetic accounts ready; credentials stay in ignored .tools.')
