"""Synthetic C2 public catalog and weekdays, isolated homepage SQLite only."""
from pathlib import Path
import runpy,json,hashlib
ROOT=Path(__file__).resolve().parents[1]
runpy.run_path(str(ROOT/'scripts/seed-season-c1-e2e.py'),run_name='__main__')
from django.db import connection
from django.utils import timezone
from recommendations.models import RecommendationAnime
from recommendations.season_calendar import snapshot_body,publish_calendar
assert Path(connection.settings_dict['NAME']).resolve()==ROOT/'.tools/homepage-a3.sqlite3'
today=timezone.localdate();year=today.year;quarter=(today.month-1)//3*3+1
ordinal=year*4+(quarter-1)//3
def adjacent(delta):
    value=ordinal+delta
    return value//4,(value%4)*3+1
groups={day:[] for day in range(1,8)}
def work(i,title,year=year,month=quarter,**changes):
    values={'title_zh':title,'title_jp':f'C2 Synthetic {i}','season':f'{year}-{month:02d}-01','source_release':f'{year}-{month:02d}-01',
        'status_type':'TV','tags':'日常,音乐','public_source_tags':'日常,音乐','nsfw':False,'discovery_regions':'|日本|',
        'discovery_metadata_version':1,'score':7.5,'rating_count':10,'collection_count':i*10,
        'cover_url':f'https://media.example.test/covers/{1902500000+i}.jpg','synopsis':'C2 合成作品简介。'*12}
    values.update(changes)
    row,_=RecommendationAnime.objects.update_or_create(bangumi_id=1902500000+i,defaults=values)
    groups[(i%7)+1].append({'id':row.bangumi_id,'type':2,'air_weekday':(i%7)+1})
    return row
for i in range(1,33):work(i,f'C2 本季作品 {i:02d}',recommendation_eligible=i!=1,
    score=0 if i==1 else 7.5)
previous=adjacent(-1);future=adjacent(1)
work(40,'C2 跨季参考',*previous)
work(41,'C2 下季预告',*future)
work(42,'C2 不应公开',nsfw=True)
work(43,'C2 本季电影',status_type='剧场版')
raw=[{'weekday':{'id':day},'items':items} for day,items in groups.items()]
encoded=json.dumps(raw,ensure_ascii=False).encode()
publish_calendar(snapshot_body(raw,hashlib.sha256(encoded).hexdigest(),timezone.now()))
(ROOT/'.tools/season-c2-fixture.json').write_text(json.dumps({'year':year,'quarter':quarter,'next_year':future[0],'next_quarter':future[1]}),encoding='utf-8')
print('C2 synthetic catalog and weekday observation ready; no production writes.')
