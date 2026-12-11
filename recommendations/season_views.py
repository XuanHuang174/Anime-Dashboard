"""Anonymous season browsing from local public data; GET never fetches or writes."""
from datetime import timedelta
import math
import re
from zoneinfo import ZoneInfo
from django.core import signing
from django.db import DatabaseError
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import permissions
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.settings import api_settings
from .catalog_refresh import digest
from .discovery_views import public_catalog, summarize, current, LIST_FIELDS
from .quality_readonly import readonly_snapshot
from .season_calendar import source_state,SOURCE
from .season_models import SeasonCalendarState
from .taxonomy import AVAILABLE_TAGS
from .resolution import resolved_records
from .airing_schedule import read_schedule
from .airing_models import AiringState
from .season_airing import card_schedules

VERSION='public-season.c2.v1'
SALT='public-season.c2.snapshot'
LIMIT=24
MAX_COHORT=1000
TYPES=('TV','WEB','OVA','剧场版')
PRIVATE_SCOPES=('active','plan','watching','completed','on_hold')


class SeasonChanged(APIException):
    status_code=409
    default_detail='季度资料或来源已变化，请重新读取这一页。'


def options_for(params,today):
    if set(params)-{'year','quarter','view','day','type','tag','sort','page','snapshot'} or any(len(params.getlist(k))!=1 for k in params):
        raise ValidationError('季度浏览参数不正确。')
    defaults={'year':str(today.year),'quarter':str((today.month-1)//3*3+1),'view':'season',
              'day':str(today.isoweekday()),'type':'','tag':'','sort':'release','page':'1'}
    p={k:params.get(k,v) for k,v in defaults.items()}
    if (not re.fullmatch('[1-9][0-9]{3}',p['year']) or p['quarter'] not in ('1','4','7','10')
        or p['view'] not in ('season','week') or p['day'] not in tuple(map(str,range(1,8)))
        or p['type'] not in ('',*TYPES) or p['tag'] not in ('',*AVAILABLE_TAGS)
        or p['sort'] not in ('release','popular') or not re.fullmatch('[1-9][0-9]{0,2}',p['page'])):
        raise ValidationError('年份、季度、题材、类型或页码不正确。')
    if p['view']=='week' and p['type'] not in ('','TV','WEB'):raise ValidationError('星期表只展示 TV／WEB 类型。')
    return {k:int(v) if k in ('year','quarter','day','page') else v for k,v in p.items()}


def qualify(query,opts,weekly=False):
    query=query.filter(discovery_regions__contains='|日本|',discovery_excluded=False,
        discovery_type__in=(opts['type'],) if opts['type'] else ('TV','WEB'))
    if opts['tag']:query=query.filter(discovery_topics__contains='|'+opts['tag']+'|')
    return query


def ordered(rows,sort):
    return sorted(rows,key=lambda r:(-(r.collection_count or 0),r.discovery_release_key or 99999999,r.bangumi_id)
                  if sort=='popular' else (r.discovery_release_key or 99999999,r.bangumi_id))


def private_membership(user,ids):
    rows=resolved_records(user,bangumi_ids=ids,include_profile=False,max_rows=10000)
    if not rows.schema_available:raise ValueError('手账身份资料尚未就绪。')
    priority={'completed':4,'watching':3,'plan':2,'on_hold':1}
    owned={}
    for row in rows:
        identity=row['resolved_bangumi_id']
        if identity in ids and (identity not in owned or priority.get(row['watch_status'],0)>priority.get(owned[identity][1],0)):
            owned[identity]=(row['pk'],row['watch_status'])
    return owned


@method_decorator(never_cache,name='dispatch')
class SeasonView(APIView):
    authentication_classes=()
    permission_classes=(permissions.AllowAny,)
    http_method_names=['get','head','options']
    private=False

    def handle_exception(self,exc):
        if isinstance(exc,(DatabaseError,ValueError)):
            return Response({'detail':'本季资料暂时未能读取，请稍后重试。'},status=503)
        return super().handle_exception(exc)

    def get(self,request):
        now=timezone.now();today=timezone.localdate(now,timezone=ZoneInfo('Asia/Shanghai'))
        params=request.query_params.copy()
        if self.private:
            if len(params.getlist('mine'))!=1 or params['mine'] not in PRIVATE_SCOPES:raise ValidationError('请选择有效的私人观看范围。')
            scope=params.pop('mine')[0]
        opts=options_for(params,today)
        if self.private:opts['mine']=scope
        is_current=(opts['year'],opts['quarter'])==(today.year,(today.month-1)//3*3+1)
        week_start=today-timedelta(days=today.weekday());week_end=week_start+timedelta(days=6)
        with readonly_snapshot():
            source=source_state(now)
            airing=read_schedule(now=now,within_snapshot=True)
            assignment={r['bangumi_id']:r['weekday'] for r in source['entries']}
            query=qualify(public_catalog(),opts)
            calendar_rows=[];references=[]
            if is_current and assignment:
                calendar_rows=list(query.filter(bangumi_id__in=assignment,discovery_type__in=('TV','WEB'))
                    .exclude(discovery_release_start__gt=week_end).only(*LIST_FIELDS).order_by('bangumi_id')[:MAX_COHORT+1])
            if opts['view']=='season':
                rows=list(query.filter(discovery_year=opts['year'],discovery_month__gte=opts['quarter'],
                    discovery_month__lt=opts['quarter']+3).only(*LIST_FIELDS).order_by('bangumi_id')[:MAX_COHORT+1])
            else:
                rows=[r for r in calendar_rows if assignment[r.bangumi_id]==opts['day']]
            if max(len(rows),len(calendar_rows))>MAX_COHORT:
                raise ValueError('季度目录超过当前处理上限。')
            membership=None
            if self.private:
                private_ids={r.bangumi_id for r in [*rows,*calendar_rows]}
                membership=private_membership(request.user,private_ids)
                statuses=('plan','watching') if scope=='active' else (scope,)
                matches={identity for identity,(_,status) in membership.items() if status in statuses}
                rows=[r for r in rows if r.bangumi_id in matches]
                calendar_rows=[r for r in calendar_rows if r.bangumi_id in matches]
            counts={day:0 for day in range(1,8)}
            for row in calendar_rows:counts[assignment[row.bangumi_id]]+=1
            if opts['view']=='season':
                references=[r for r in calendar_rows if r.discovery_year and r.discovery_month
                    and (r.discovery_year,r.discovery_month)<(opts['year'],opts['quarter'])]
            rows=ordered(rows,opts['sort']);references=ordered(references,'release')
            identity_opts={k:v for k,v in opts.items() if k!='page'}
            revision=digest([identity_opts,today.isoformat(),source['snapshot'],source['status'],source['revision'],
                [summarize(r) for r in rows],[summarize(r) for r in references],counts,
                [request.user.pk,sorted(membership.items())] if self.private else None,
                airing['revision'],airing['status']])
            token=request.query_params.get('snapshot')
            if opts['page']>1 and not token:raise ValidationError('翻页需要当前浏览凭据。')
            if token:
                if len(token)>4096:raise ValidationError('浏览凭据超限。')
                try:known=signing.loads(token,salt=SALT,max_age=900)
                except signing.BadSignature:raise SeasonChanged() from None
                if known!={'revision':revision}:raise SeasonChanged()
            else:token=signing.dumps({'revision':revision},salt=SALT)
            total=len(rows);pages=max(1,math.ceil(total/LIMIT))
            if opts['page']>pages:raise ValidationError('该页已经不存在，请返回第一页。')
            selected=rows[(opts['page']-1)*LIMIT:opts['page']*LIMIT]
            reference_preview=references[:6]
            schedules=card_schedules(airing,{r.bangumi_id for r in [*selected,*reference_preview]},
                                    assignment if is_current else {},now)
            def item(row):
                value=summarize(row)
                value['source_weekday']=assignment.get(row.bangumi_id) if is_current else None
                value['broadcast_time']=None;value['broadcast_time_zone']=None
                value['airing']=schedules[row.bangumi_id]
                return value
            results=[item(row) for row in selected]
            extra=[item(row) for row in reference_preview]
        if not current([*selected,*reference_preview]) or (SeasonCalendarState.objects.filter(pk=1).values_list('revision',flat=True).first() or 0)!=source['revision']:
            raise SeasonChanged()
        if self.private and private_membership(request.user,private_ids)!=membership:raise SeasonChanged()
        if (AiringState.objects.filter(pk=1).values_list('revision',flat=True).first() or 0)!=airing['revision']:
            raise SeasonChanged()
        return Response({'version':VERSION,'options':opts,'results':results,'count':total,'page':opts['page'],'pages':pages,
            **({'owner_id':request.user.pk,'journal_scope':scope} if self.private else {}),
            'page_size':LIMIT,'snapshot':token,'reference_results':extra,'reference_count':len(references),
            'reference_confirmed_ongoing':False,'days':[{'weekday':day,'count':counts[day]} for day in range(1,8)],
            'today':today.isoformat(),'week_start':week_start.isoformat(),'week_end':week_end.isoformat(),
            'calendar':{'status':source['status'],'observed_at':source['observed_at'],'source_url':SOURCE,
                'available_for_selection':is_current and source['status']=='fresh','precise_times':False,
                'scope':'current_source_weekdays','max_age_hours':72},
            'airing':{'status':airing['status'],'revision':airing['revision'],
                'observed_at':airing.get('observed_at'),'timezone':'Asia/Shanghai','max_age_hours':24},
            'filters':{'tags':AVAILABLE_TAGS,'types':TYPES},
            'coverage':{'region':'日本','default_types':['TV','WEB'],'complete_season_claimed':False,'minimum_votes':0}})


class SeasonJournalView(SeasonView):
    authentication_classes=api_settings.DEFAULT_AUTHENTICATION_CLASSES
    permission_classes=(permissions.IsAuthenticated,)
    private=True
