"""F2 read-only public episodes and owner calendar. No upstream requests/ICS writes."""
from collections import defaultdict
from datetime import date, timedelta
import math
import re
from zoneinfo import ZoneInfo

from django.core import signing
from django.db import DatabaseError
from django.utils import timezone
from rest_framework import permissions
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.views import APIView

from .airing_schedule import read_schedule
from .airing_sources import stamp
from .catalog_refresh import digest
from .discovery_views import public_catalog, summarize, LIST_FIELDS
from .quality_readonly import readonly_snapshot
from .season_calendar import source_state
from .season_views import private_membership
from .taxonomy import AVAILABLE_TAGS

VERSION='public-airing.f2.v1'
SALT='airing-workspace.f2.v1'
PAGE_SIZE=24
SCOPES=('active','watching','plan','completed','on_hold')
ZONES=('Asia/Shanghai','Asia/Tokyo')


class AiringChanged(APIException):
    status_code=409
    default_detail='日程或手账已变化，请重新读取当前日期。'


def options(params,now,private=False,detail=False):
    allowed={'tz'} if detail else {'date','span','tz','tag','type','page','reference_page','snapshot'} | ({'mine','layers','upcoming'} if private else set())
    if set(params)-allowed or any(len(params.getlist(k))!=1 for k in params):
        raise ValidationError('日程参数不正确。')
    zone=params.get('tz','Asia/Shanghai')
    if zone not in ZONES:raise ValidationError('请选择北京时间或日本时间。')
    today=now.astimezone(ZoneInfo(zone)).date()
    if detail:return {'tz':zone,'date':today.isoformat(),'span':'detail','page':1,'reference_page':1,'tag':'','type':''}
    raw=params.get('date',today.isoformat())
    try:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',raw):raise ValueError()
        day=date.fromisoformat(raw)
        if abs((day-today).days)>366:raise ValueError()
    except ValueError:raise ValidationError('日期须在今天前后一年以内。') from None
    result={'date':raw,'span':params.get('span','week'),'tz':zone,'tag':params.get('tag',''),'type':params.get('type','')}
    if result['span'] not in ('day','week') or result['tag'] not in ('',*AVAILABLE_TAGS) or result['type'] not in ('','TV','WEB'):
        raise ValidationError('日程范围或筛选条件不正确。')
    for key in ('page','reference_page'):
        value=params.get(key,'1')
        if not re.fullmatch(r'[1-9]\d{0,3}',value):raise ValidationError('日程页码不正确。')
        result[key]=int(value)
    if private:
        result.update(mine=params.get('mine','watching'),layers=params.get('layers','both'))
        if result['mine'] not in SCOPES or result['layers'] not in ('both','broadcast','plans'):
            raise ValidationError('私人日历范围不正确。')
        result['upcoming']=params.get('upcoming','0')
        if result['upcoming'] not in ('0','1') or result['upcoming']=='1' and result['layers']!='broadcast':
            raise ValidationError('近期放送只筛选已排定的新集。')
    return result


def period(opts):
    day=date.fromisoformat(opts['date'])
    first=day-timedelta(days=day.weekday()) if opts['span']=='week' else day
    last=first+timedelta(days=31 if opts['span']=='detail' else 7 if opts['span']=='week' else 1)
    return first,last


def episode_rows(source,works,opts,now):
    zone=ZoneInfo(opts['tz']);first,last=period(opts)
    grouped=defaultdict(list)
    for row in source['events']:
        if row['bangumi_id'] in works and row['in_window']:
            grouped[(row['bangumi_id'],row['episode'])].append(row)
    result=[]
    for (identity,episode),rows in grouped.items():
        chosen=next((row for row in rows if row['canonical']),None)
        # All channels are preserved, but uncertain/withdrawn times are never
        # shown as an actionable new exact appointment.
        candidate=chosen or min(rows,key=lambda row:(row['start'],row['pid']))
        day=stamp(candidate['start']).astimezone(zone).date()
        if not first<=day<last:continue
        state=('cancelled' if all(row['deleted'] for row in rows) else 'conflict' if any(row['conflict'] for row in rows)
               else 'reference' if not source['precise_ready'] else 'elapsed' if stamp(candidate['start'])<=now else 'scheduled')
        valid=chosen is not None and state in ('scheduled','elapsed','reference')
        result.append({'kind':'broadcast','key':f'airing:{identity}:{episode}','date':day.isoformat(),
            'start':candidate['start'] if valid else None,'end':candidate['end'] if valid else None,
            'episode':episode,'state':state,'changed':any(row['offset'] or row['warning']=='1' for row in rows),
            'item':summarize(works[identity]),'channel':candidate['channel_name'],
            'channels':[{'name':row['channel_name'],'start':row['start'],'end':row['end'],'cancelled':row['deleted'],
                         'conflict':row['conflict'],'source_url':row['source_url']} for row in sorted(rows,key=lambda r:(r['start'],r['channel']))]})
    return result


def reference_rows(source,weekdays,works,opts,now,detail=False):
    first,last=period(opts)
    # Weekday-only observations belong to the current source table, not any
    # arbitrary historical/future civil date or a converted midnight time.
    today=now.astimezone(ZoneInfo('Asia/Shanghai')).date()
    current_week=first<=today<last
    assignment={row['bangumi_id']:row['weekday'] for row in weekdays['entries']} if current_week or detail else {}
    known={row['bangumi_id'] for row in source['events'] if row['canonical'] and not row['deleted']}
    uncertain={row['bangumi_id'] for row in source['unobserved']}
    conflicts={row['bangumi_id'] for row in source['events'] if row['conflict']}
    cycles={row['bangumi_id']:row for row in source['cycles']}
    platforms=defaultdict(list)
    for row in source['platforms']:platforms[row['bangumi_id']].append(row)
    result=[]
    for identity,work in works.items():
        if identity in known and identity not in uncertain|conflicts and not detail:continue
        cycle=cycles.get(identity)
        platform=platforms.get(identity,[])
        precision='unobserved' if identity in uncertain else 'conflict' if identity in conflicts else 'cycle' if cycle or any(row['cycle'] for row in platform) else 'weekday' if identity in assignment else 'unknown'
        result.append({'item':summarize(work),'precision':precision,'weekday':assignment.get(identity),
                       'cycle':cycle,'platforms':platform})
    return sorted(result,key=lambda r:(r['precision']=='unknown',r['item']['bangumi_id']))


def own_plans(user,opts):
    from anime.plan_calendar import plans,title,exact_day,MAX_PLANS
    from anime.models import WatchPlanQueue
    first,last=period(opts)
    rows=list(plans(user.pk)[:MAX_PLANS+1])
    if len(rows)>MAX_PLANS:raise ValueError('私人计划超过日历处理上限。')
    result=[];missing=0
    for plan in rows:
        day=exact_day(plan.planned_for)
        if not day:missing+=1;continue
        if first<=day<last:
            result.append({'kind':'plan','key':f'plan:{plan.record_id}','record_id':plan.record_id,'title':title(plan.record),
                           'date':day.isoformat(),'all_day':True,'priority':plan.priority})
    return result,{'active':len(rows),'without_exact_date':missing,
                   'revision':WatchPlanQueue.objects.filter(user=user).values_list('revision',flat=True).first() or 0}


class AiringView(APIView):
    authentication_classes=()
    permission_classes=(permissions.AllowAny,)
    http_method_names=['get','head','options']
    private=False

    def finalize_response(self,request,response,*args,**kwargs):
        for key,value in {'Cache-Control':'private, no-store, max-age=0','Vary':'Authorization, Cookie',
                          'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'}.items():response[key]=value
        return super().finalize_response(request,response,*args,**kwargs)

    def handle_exception(self,exc):
        if isinstance(exc,(DatabaseError,ValueError)):
            return Response({'detail':'放送日程暂未就绪，请稍后重试；原观看安排没有改变。'},status=503)
        return super().handle_exception(exc)

    def get(self,request,bangumi_id=None):
        now=timezone.now();opts=options(request.query_params,now,self.private,bangumi_id is not None)
        first,last=period(opts)
        with readonly_snapshot():
            source=read_schedule(now=now,within_snapshot=True)
            weekdays=source_state(now)
            # The source may contain platform/cycle references for the entire
            # historical catalog. Those are annotations, not dated candidates.
            # The requested quarter and current weekday table supply reference
            # candidates; explicit episode observations retain cross-season TV.
            ids={row['bangumi_id'] for row in source['events']} | {row['bangumi_id'] for row in source['unobserved']}
            from django.db.models import Q
            quarter=(first.month-1)//3*3+1
            query=public_catalog().filter(bangumi_id=bangumi_id) if bangumi_id else public_catalog().filter(
                Q(bangumi_id__in=ids|{row['bangumi_id'] for row in weekdays['entries']}) |
                Q(discovery_year=first.year,discovery_month__gte=quarter,discovery_month__lt=quarter+3)).filter(
                    discovery_regions__contains='|日本|',discovery_type__in=('TV','WEB'),discovery_excluded=False)
            if opts['tag']:query=query.filter(discovery_topics__contains='|'+opts['tag']+'|')
            if opts['type']:query=query.filter(discovery_type=opts['type'])
            works=list(query.only(*LIST_FIELDS).order_by('bangumi_id')[:1001])
            if len(works)>1000:raise ValueError('放送候选超过处理上限。')
            if bangumi_id and not works:raise NotFound('作品不在当前公开目录。')
            membership={}
            if self.private:
                membership=private_membership(request.user,{row.bangumi_id for row in works})
                states=('plan','watching') if opts['mine']=='active' else (opts['mine'],)
                works=[row for row in works if membership.get(row.bangumi_id,(None,None))[1] in states]
            works={row.bangumi_id:row for row in works}
            entries=episode_rows(source,works,opts,now)
            references=reference_rows(source,weekdays,works,opts,now,bangumi_id is not None)
            coverage=None
            if self.private:
                for row in entries:row['record_id']=membership[row['item']['bangumi_id']][0]
                plans,coverage=own_plans(request.user,opts)
                if opts['layers']=='plans':entries=[];references=[]
                if opts['layers']!='broadcast':entries+=plans
                if opts['upcoming']=='1':entries=[row for row in entries if row['kind']=='broadcast' and row['state']=='scheduled']
            entries.sort(key=lambda row:(row['date'],row['kind']=='broadcast',row['kind']=='broadcast' and row.get('start') is None,row.get('start') or '',row['key']))
            identity_opts={k:v for k,v in opts.items() if k not in ('page','reference_page')}
            revision=digest([identity_opts,source.get('snapshot'),source['status'],weekdays['snapshot'],
                             entries,references,[request.user.pk,membership,coverage] if self.private else None])
            token=request.query_params.get('snapshot')
            if (opts['page']>1 or opts['reference_page']>1) and not token:raise ValidationError('翻页需要当前日程凭据。')
            if token:
                if len(token)>4096:raise ValidationError('日程凭据超限。')
                try:known=signing.loads(token,salt=SALT,max_age=900)
                except signing.BadSignature:raise AiringChanged() from None
                if known!={'revision':revision}:raise AiringChanged()
            else:token=signing.dumps({'revision':revision},salt=SALT)
            def paged(rows,key):
                pages=max(1,math.ceil(len(rows)/PAGE_SIZE))
                if opts[key]>pages:raise ValidationError('该日程页已不存在，请返回第一页。')
                return rows[(opts[key]-1)*PAGE_SIZE:opts[key]*PAGE_SIZE],pages
            selected,pages=paged(entries,'page');refs,ref_pages=paged(references,'reference_page')
            next_episode=next((row for row in entries if row['kind']=='broadcast' and row['state']=='scheduled'),None)
        return Response({'version':VERSION,'options':opts,'today':now.astimezone(ZoneInfo(opts['tz'])).date().isoformat(),
            'period_start':first.isoformat(),'period_end':last.isoformat(),'source':{k:source.get(k) for k in ('status','observed_at','window','revision','precise_ready')},
            'results':selected,'count':len(entries),'pages':pages,'page':opts['page'],'references':refs,'reference_count':len(references),
            'reference_pages':ref_pages,'reference_page':opts['reference_page'],'snapshot':token,
            'filters':{'tags':AVAILABLE_TAGS,'types':['TV','WEB']},
            **({'next_episode':next_episode} if bangumi_id else {}),
            **({'owner_id':request.user.pk,'plan_coverage':coverage} if self.private else {})})


class PrivateAiringView(AiringView):
    authentication_classes=api_settings.DEFAULT_AUTHENTICATION_CLASSES
    permission_classes=(permissions.IsAuthenticated,)
    private=True
