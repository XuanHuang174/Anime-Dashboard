"""Fresh synthetic F3 job: acknowledged baseline plus both-side edits."""
import json
import runpy
from pathlib import Path
from uuid import uuid4
from unittest.mock import patch

root=Path(__file__).resolve().parents[1]
context=runpy.run_path(str(root/'scripts'/'seed-import-f2-e2e.py'))
user=context['user'];collections=context['collections'];details=context['details'];record=context['records'][0]
from anime.import_plans import create_plan,scan_plan,read_plan,apply_plan
from django.http import QueryDict
with patch('anime.import_plans.MetadataScraper.get_user_anime_collections',side_effect=lambda uid,offset,limit:{'total':len(collections),'data':collections[offset:offset+limit]}),patch('anime.import_plans.MetadataScraper.get_bangumi_details',side_effect=details):
    def ready():
        plan=create_plan(user,{'uid':'synthetic-f3','request_id':str(uuid4())})
        for cursor in range(len(collections)):scan_plan(user,plan['id'],{'cursor':cursor})
        return read_plan(user,plan['id'],QueryDict())
    collections[0]['comment']='F3 上次确认的来源评价';initial=ready()
    apply_plan(user,initial['id'],{'revision':initial['revision'],'token':initial['token'],'operation_id':str(uuid4()),'decisions':[{'item_id':initial['items'][0]['id'],'action':'keep'}]})
    record.review='F3 本地后来填写的长评';record.save(update_fields=['review'])
    collections[0]['comment']='F3 来源后来修改的评价';current=ready()
fixture=json.loads((root/'.tools'/'import-f2-fixture.json').read_text(encoding='utf-8'))
fixture['plan_id']=current['id'];fixture['source_uid']='synthetic-f3'
(root/'.tools'/'import-f3-fixture.json').write_text(json.dumps(fixture),encoding='utf-8')
print('F3 synthetic tasks ready; private credentials remain in ignored .tools.')
