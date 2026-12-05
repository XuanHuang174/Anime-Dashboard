"""D3 synthetic owners; isolated D2 SQLite only, no deletes."""
import runpy,json
from uuid import uuid4
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
runpy.run_path(str(ROOT/'scripts/seed-rankings-d2-e2e.py'),run_name='__main__')
from django.contrib.auth import get_user_model
from django.db import connection
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken
from anime.models import Anime,UserAnimeRecord
from recommendations.models import RecommendationAnime
assert Path(connection.settings_dict['NAME']).resolve()==ROOT/'.tools/rankings-d2.sqlite3'
client=APIClient();top=client.get('/api/rankings/').data
ids=[]
for page in range(1,6):
    response=top if page==1 else client.get('/api/rankings/',{'page':page,'context':top['context']}).data
    ids.extend(r['bangumi_id'] for r in response['results'])
users={}
for name in ('D3SyntheticA','D3SyntheticB'):
    username=name+uuid4().hex[:10]
    user=get_user_model().objects.create_user(username=username,email=username+'@example.test')
    user.set_password('synthetic-d3-only-7c');user.save()
    token=RefreshToken.for_user(user);users[name]={'username':username,'access':str(token.access_token),'refresh':str(token),'id':user.pk}
    for index,identity in enumerate(ids[:35] if name.endswith('A') else ids[50:55]):
        work=RecommendationAnime.objects.get(bangumi_id=identity)
        anime,_=Anime.objects.get_or_create(bgm_id=identity,defaults={'chinese_title':work.title_zh,'japanese_title':work.title_jp,'airing_period':work.season})
        UserAnimeRecord.objects.update_or_create(user=user,anime=anime,defaults={'watch_status':'completed' if index<5 and name.endswith('A') else 'plan','personal_score':8.8,'review':'D3 synthetic private review'})
(ROOT/'.tools/rankings-d2-fixtures/d3-session.json').write_text(json.dumps({'users':users,'ranked_ids':ids}),encoding='utf-8')
print('D3 synthetic owners ready; public source unchanged.')
