"""C3 synthetic accounts and records, dedicated local SQLite only."""
from pathlib import Path
import runpy,json
from uuid import uuid4
ROOT=Path(__file__).resolve().parents[1]
runpy.run_path(str(ROOT/'scripts/seed-season-c2-e2e.py'),run_name='__main__')
from django.db import connection
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken
from anime.models import Anime,UserAnimeRecord
from recommendations.models import RecommendationAnime
assert Path(connection.settings_dict['NAME']).resolve()==ROOT/'.tools/homepage-a3.sqlite3'
users={}
run=uuid4().hex[:8]
for label in ('owner','other'):
    username=f'C3Synthetic-{run}-{label}'
    user=get_user_model().objects.create_user(username=username,email=f'c3-{run}-{label}@example.test')
    user.is_active=True;user.set_password('C3-local-synthetic-only');user.save()
    token=RefreshToken.for_user(user);users[label]={'id':user.pk,'username':username,'access':str(token.access_token),'refresh':str(token)}
owner=get_user_model().objects.get(pk=users['owner']['id']);other=get_user_model().objects.get(pk=users['other']['id'])
records={}
for i in [*range(1,29),40]:
    work=RecommendationAnime.objects.get(bangumi_id=1902500000+i)
    anime,_=Anime.objects.get_or_create(bgm_id=work.bangumi_id,defaults={'chinese_title':work.title_zh,'japanese_title':work.title_jp,'airing_period':work.season})
    record,_=UserAnimeRecord.objects.update_or_create(user=owner,anime=anime,defaults={'watch_status':{1:'watching',2:'completed',3:'on_hold'}.get(i,'plan'),'personal_score':'9.4','review':'C3 必须保留的私人长评'})
    records[str(i)]=record.pk
    if i==1:UserAnimeRecord.objects.update_or_create(user=other,anime=anime,defaults={'watch_status':'plan','review':'C3 另一账号私人长评'})
# A long title exercises phone wrapping and the filled cover's full card height.
row=RecommendationAnime.objects.get(bangumi_id=1902500004);row.title_zh='C2 本季作品 04 · 很长的合成作品标题用于检查海报铺满与多行按钮布局';row.save(update_fields=('title_zh',))
(ROOT/'.tools/season-c3-fixture.json').write_text(json.dumps({'users':users,'records':records}),encoding='utf-8')
print('C3 local synthetic users and exact identities ready; no production writes.')
