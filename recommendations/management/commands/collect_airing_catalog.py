"""Capture ONLY the site's anonymous season API for an offline F1 audit."""
import json
from datetime import datetime, timezone
from pathlib import Path
import requests

from django.core.management.base import BaseCommand, CommandError
from recommendations.catalog_refresh import digest
from recommendations.source_pipeline import artifact_writer

API = 'https://anime-dashboard-api-dv0s.onrender.com/api/season/'


def capture(year, quarter, get=requests.get):
    rows,weekdays,receipts = {},{},[]
    for day in [None,*range(1,8)]:
        page,pages,snapshot = 1,1,None
        group_ids=set();expected_count=None
        while page<=pages:
            params={'year':year,'quarter':quarter,'page':page,'view':'week' if day else 'season'}
            if day: params['day']=day
            if snapshot: params['snapshot']=snapshot
            response=get(API,params=params,timeout=45,headers={'User-Agent':'Anime-Dashboard-F1-Public-Audit (+https://xh-anime.com/)'})
            response.raise_for_status(); data=response.json()
            if (data.get('version')!='public-season.c2.v1' or data.get('page')!=page
                or type(data.get('pages')) is not int or not 1<=data['pages']<=50 or not isinstance(data.get('snapshot'),str)):
                raise ValueError('Public season response does not match expected contract')
            if snapshot and data['snapshot']!=snapshot:
                raise ValueError('Public snapshot changed between pages')
            if expected_count is None:expected_count=data['count']
            if data['count']!=expected_count:
                raise ValueError('Public count changed between pages')
            for item in data['results']:
                if item['bangumi_id'] in group_ids:raise ValueError('Duplicate public pagination item')
                group_ids.add(item['bangumi_id'])
            pages=data['pages']; snapshot=data['snapshot']
            receipts.append({'url':response.url,'snapshot':snapshot})
            for item in data['results']+data['reference_results']:
                identity=item['bangumi_id']
                if type(identity) is not int or identity<=0 or item['type'] not in ('TV','WEB') or not isinstance(item['regions'],list) or '日本' not in item['regions']:
                    raise ValueError('Unexpected public cohort item')
                row={'bangumi_id':identity,'title_zh':item['title'],'title_jp':item['original'],'nsfw':False,
                     'discovery_excluded':False,'discovery_regions':'|'+'|'.join(item['regions'])+'|','discovery_type':item['type'],
                     'discovery_year':item['year'] or 0,'discovery_month':item['month'] or 0}
                if identity in rows and rows[identity]!=row:
                    raise ValueError('Public metadata changed during capture; retry later')
                rows[identity]=row
                if item.get('source_weekday') in range(1,8): weekdays[identity]=item['source_weekday']
            page+=1
        if len(group_ids)!=expected_count:
            raise ValueError('Public cohort pagination was incomplete')
    body={'version':'public-airing-catalog.f1.v1','year':year,'quarter':quarter,
          'observed_at':datetime.now(timezone.utc).isoformat(),'scope':'complete_quarter_and_current_weekly_reference',
          'receipts':receipts,'rows':sorted(rows.values(),key=lambda r:r['bangumi_id']),
          'weekdays':[{'bangumi_id':i,'weekday':day} for i,day in sorted(weekdays.items())]}
    return {'id':digest(body),**body}


class Command(BaseCommand):
    help='Capture anonymous public cohort for offline F1 coverage. Never uses login, local DB or writes the site.'
    def add_arguments(self,parser):
        parser.add_argument('--year',type=int,required=True)
        parser.add_argument('--quarter',type=int,choices=(1,4,7,10),required=True)
        parser.add_argument('--output',type=Path,required=True)
    def handle(self,*args,**opts):
        try:
            if opts['output'].exists():raise ValueError('Use a new public snapshot path')
            result=capture(opts['year'],opts['quarter'])
            with artifact_writer(opts['output']) as out:json.dump(result,out,ensure_ascii=False)
            self.stdout.write(json.dumps({'catalog':result['id'],'works':len(result['rows'])}))
        except Exception as exc:
            raise CommandError(str(exc) if isinstance(exc,ValueError) else type(exc).__name__) from None
