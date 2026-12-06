"""Stable episode feeds. GETs never write or contact upstream services.

Derived ledgers reconcile on explicit settings changes, after source publication
and after private membership changes. A failed/missed reconciliation fails closed
until the explicit refresh command; it never releases an old owner's selection.
"""
from datetime import timedelta, timezone as utc
import hashlib
import logging
import re
import secrets
from types import SimpleNamespace
from uuid import UUID, uuid5
from urllib.parse import urlsplit

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException, NotFound, ValidationError

from recommendations.airing_schedule import read_schedule
from recommendations.airing_sources import stamp
from recommendations.catalog_refresh import digest
from recommendations.discovery_views import public_catalog
from recommendations.season_views import private_membership
from .airing_calendar_models import AiringCalendarSubscription as Subscription, AiringCalendarEvent as Event, AiringCalendarOperation as Operation
from .plan_calendar import escape, fold

VERSION = 'journal.airing-calendar.f3.v1'
PREFIX = '/api/airing/calendar/feed/'
MAX_EVENTS = 5000
MAX_SELECTED = 200
SCOPES = ('watching','active','selected')
REMINDERS = (-1,0,5,15,30)


class CalendarChanged(APIException):
    status_code = 409
    default_detail = '放送来源、观看范围或订阅已变化，请重新预览。'


class CalendarUnavailable(APIException):
    status_code = 503
    default_detail = '放送日历尚未就绪，请刷新订阅预览；个人观看计划不受影响。'


def selection(scope, ids, reminder):
    if scope not in SCOPES or type(reminder) is not int or reminder not in REMINDERS:
        raise ValidationError('请选择有效的放送范围和提醒时间。')
    if not isinstance(ids,list) or len(ids)>MAX_SELECTED or any(type(i) is not int or not 0<i<2**31 for i in ids) or len(set(ids))!=len(ids):
        raise ValidationError('作品选择不正确，最多选择 200 部。')
    if scope!='selected' and ids:
        raise ValidationError('自动范围不接受额外作品。')
    return scope,sorted(ids),reminder


def options(params):
    if set(params)-{'scope','ids','reminder'} or any(len(params.getlist(k))!=1 for k in params):
        raise ValidationError('放送订阅预览条件不正确。')
    ids=params.get('ids','')
    if len(ids)>2200 or ids and not re.fullmatch(r'[1-9][0-9]*(,[1-9][0-9]*)*',ids):
        raise ValidationError('作品选择不正确。')
    try:reminder=int(params.get('reminder','-1'))
    except ValueError:raise ValidationError('提醒时间不正确。') from None
    return selection(params.get('scope','watching'),[int(i) for i in ids.split(',')] if ids else [],reminder)


def context(user, scope, selected, now):
    source=read_schedule(now=now,within_snapshot=True)
    # Current public eligibility is enforced even for old ledger/tombstone IDs.
    previous_ids=set(Event.objects.filter(subscription__user=user).values_list('bangumi_id',flat=True))
    works=list(public_catalog().filter(discovery_regions__contains='|日本|',discovery_type__in=('TV','WEB'),discovery_excluded=False)
               .filter(bangumi_id__in={r['bangumi_id'] for r in source['events']} | set(selected) | previous_ids)
               .values('bangumi_id','title_zh','title_jp').order_by('bangumi_id')[:1001])
    if len(works)>1000:raise CalendarUnavailable()
    titles={r['bangumi_id']:re.sub(r'[\x00-\x1f\x7f]',' ',r['title_zh'] or r['title_jp'] or '未命名作品')[:200] for r in works}
    if scope=='selected':chosen=set(selected)&set(titles)
    else:
        membership=private_membership(user,set(titles))
        chosen={i for i,(_,state) in membership.items() if state in (('watching','plan') if scope=='active' else ('watching',))}
    rows={(r['bangumi_id'],r['episode']):r for r in source['events'] if r['canonical'] and not r['deleted'] and r['in_window'] and r['bangumi_id'] in chosen}
    if len(rows)>MAX_EVENTS:raise CalendarUnavailable()
    grouped={}
    for r in source['events']:
        if r['bangumi_id'] in chosen:
            grouped.setdefault((r['bangumi_id'],r['episode']),[]).append(r)
    fingerprint=digest([source.get('snapshot'),source['revision'],scope,selected,sorted(chosen),titles])
    return SimpleNamespace(source=source,titles=titles,chosen=chosen,rows=rows,grouped=grouped,fingerprint=fingerprint,now=now)


def projected(sub, ctx):
    """No fabricated recurring events; retain missed observations as uncertain."""
    cutoff=ctx.now-timedelta(days=30)
    existing=list(sub.events.order_by('pk')[:MAX_EVENTS+1]) if sub and sub.pk else []
    if len(existing)>MAX_EVENTS:raise CalendarUnavailable()
    old={(e.bangumi_id,e.episode):e for e in existing}
    allowed=set(public_catalog().filter(bangumi_id__in={k[0] for k in old},discovery_regions__contains='|日本|',discovery_type__in=('TV','WEB'),discovery_excluded=False).values_list('bangumi_id',flat=True))
    result={}
    for key in set(ctx.rows)|set(old):
        row=ctx.rows.get(key);prior=old.get(key)
        if prior and prior.end<cutoff and (not row or stamp(row['end'])<cutoff):continue
        if row and (prior or sub.state=='active' and ctx.source['precise_ready'] and stamp(row['start'])>=ctx.now) and stamp(row['end'])>=cutoff:
            result[key]={'start':stamp(row['start']),'end':stamp(row['end']),'title':ctx.titles[key[0]],'channel':row['channel_name'],
                         'source_url':row['source_url'],'state':'confirmed'}
        elif prior:
            values={k:getattr(prior,k) for k in ('start','end','title','channel','source_url','state')}
            if key[0] not in ctx.chosen or key[0] not in allowed or sub.state=='paused' or ctx.grouped.get(key) and all(r['deleted'] for r in ctx.grouped[key]):
                values.update(title='',channel='',source_url='',state='cancelled')
            elif prior.state!='cancelled' and prior.start>=ctx.now:
                values['state']='tentative'
            result[key]=values
    if sub and sub.state=='paused':
        for values in result.values():values.update(title='',channel='',source_url='',state='cancelled')
    if len(result)>MAX_EVENTS:raise CalendarUnavailable()
    return result


def reconcile(sub, ctx):
    values=projected(sub,ctx)
    old={(r.bangumi_id,r.episode):r for r in sub.events.all()}
    changes=[]
    for key,body in values.items():
        row=old.get(key)
        if row and all(getattr(row,k)==v for k,v in body.items()):continue
        row=row or Event(subscription=sub,bangumi_id=key[0],episode=key[1])
        for k,v in body.items():setattr(row,k,v)
        row.changed_at=ctx.now;changes.append(row)
    if changes or sub.fingerprint!=ctx.fingerprint:
        sub.revision+=1;sub.changed_at=ctx.now
    sub.fingerprint=ctx.fingerprint
    sub.save()
    sub.events.filter(end__lt=ctx.now-timedelta(days=30),changed_at__lt=ctx.now-timedelta(days=30)).delete()
    for row in changes:row.save()


def preview(user, choice=None, *, ctx=None):
    sub=Subscription.objects.filter(user=user).first()
    scope,ids,reminder=choice or ((sub.scope,sub.selected,sub.reminder) if sub else ('watching',[],-1))
    now=timezone.now();ctx=ctx or context(user,scope,ids,now)
    ready=sorted((r for r in ctx.rows.values() if stamp(r['start'])>=now),key=lambda r:(r['start'],r['bangumi_id'],r['episode'])) if ctx.source['precise_ready'] else []
    candidates=[{'id':i,'title':t} for i,t in sorted(ctx.titles.items())]
    return {'version':VERSION,'owner_id':user.pk,'revision':sub.revision if sub else 0,'fingerprint':ctx.fingerprint,
            'subscription':{'state':sub.state if sub else 'none','scope':sub.scope if sub else 'watching','ids':sub.selected if sub else [],'reminder':sub.reminder if sub else -1},
            'choice':{'scope':scope,'ids':ids,'reminder':reminder},'source':{k:ctx.source.get(k) for k in ('status','observed_at','window','precise_ready')},
            'count':len(ready),'results':[{'id':r['bangumi_id'],'episode':r['episode'],'start':r['start'],'end':r['end'],'title':ctx.titles[r['bangumi_id']],'channel':r['channel_name']} for r in ready[:20]],
            'candidates':candidates,'selected_count':len(ctx.chosen),'feed_path':None,'replayed':False,
            'needs_sync':bool(sub and sub.state!='revoked' and sub.fingerprint!=ctx.fingerprint),
            'policy':{'cancellation_days':30,'reminder_optional':True,'private_notes':False}}


@transaction.atomic
def command(user,raw):
    required={'action','revision','operation_id'}
    action=raw.get('action') if isinstance(raw,dict) else None
    extra={'scope','ids','reminder','fingerprint','acknowledged'} if action in ('create','configure') else {'acknowledged'} if action=='rotate' else set()
    if not isinstance(raw,dict) or set(raw)!=required|extra or action not in ('create','configure','pause','resume','rotate','revoke','refresh') or type(raw['revision']) is not int or raw['revision']<0:
        raise ValidationError('放送订阅操作字段不正确。')
    try:operation=UUID(str(raw['operation_id']))
    except (ValueError,TypeError,AttributeError):raise ValidationError('操作标识无效。') from None
    if 'acknowledged' in extra and raw['acknowledged'] is not True:raise ValidationError('请确认专属链接与提醒的访问范围。')
    chosen=selection(raw['scope'],raw['ids'],raw['reminder']) if action in ('create','configure') else None
    # Subscription lock only. Never lock source/catalog/private records while
    # holding it; on-commit reconciliation runs after their write transactions.
    Subscription.objects.get_or_create(user=user)
    sub=Subscription.objects.select_for_update().get(user=user)
    hashed=digest(raw)
    prior=Operation.objects.filter(subscription=sub,operation_id=operation).first()
    if prior:
        if prior.request_hash!=hashed:raise CalendarChanged()
        result=preview(user);result['replayed']=True;return result
    if sub.revision!=raw['revision']:raise CalendarChanged()
    allowed={'create':('revoked',),'configure':('active','paused'),'pause':('active',),'resume':('paused',),'rotate':('active','paused'),'revoke':('active','paused'),'refresh':('active','paused')}
    if sub.state not in allowed[action]:raise CalendarChanged()
    choice=chosen or (sub.scope,sub.selected,sub.reminder)
    ctx=context(user,choice[0],choice[1],timezone.now())
    if chosen and (not isinstance(raw['fingerprint'],str) or raw['fingerprint']!=ctx.fingerprint):raise CalendarChanged()
    if action in ('create','resume') and (not ctx.source['precise_ready'] or not ctx.rows):raise CalendarUnavailable()
    token=None
    if action in ('create','rotate'):
        token=secrets.token_urlsafe(32);sub.token_hash=hashlib.sha256(token.encode()).hexdigest()
    sub.scope,sub.selected,sub.reminder=choice
    if action in ('create','resume'):sub.state='active'
    if action=='pause':sub.state='paused'
    if action=='revoke':sub.state='revoked';sub.token_hash=None
    sub.revision+=1;sub.changed_at=ctx.now;sub.save()
    if action=='revoke':sub.events.all().delete()
    else:reconcile(sub,ctx)
    Operation.objects.create(subscription=sub,operation_id=operation,request_hash=hashed)
    result=preview(user)
    if token:result['feed_path']=PREFIX+token+'.ics'
    return result


@transaction.atomic
def sync_owner(user_id):
    sub=Subscription.objects.select_for_update().select_related('user').filter(user_id=user_id,state__in=('active','paused')).first()
    if sub:reconcile(sub,context(sub.user,sub.scope,sub.selected,timezone.now()))


def safe_sync_owner(user_id):
    try:sync_owner(user_id)
    except Exception:
        # No secret URL, source payload or private record in diagnostics.
        logging.getLogger(__name__).warning('Episode calendar reconciliation pending; use sync_airing_calendars')


def sync_all():
    for user_id in Subscription.objects.filter(state__in=('active','paused'),user__is_active=True).values_list('user_id',flat=True).iterator(chunk_size=100):
        safe_sync_owner(user_id)


def render(sub,rows,ctx, *, snapshot=False):
    origin=settings.FRONTEND_URL.rstrip('/');parsed=urlsplit(origin)
    if parsed.scheme not in ('http','https') or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment or re.search(r'[\s\x00-\x1f]',origin) or parsed.scheme!='https' and not settings.DEBUG:
        raise ValidationError('手账返回地址未正确配置。')
    stale=not ctx.source['precise_ready']
    lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Anime Dashboard//Episode Calendar F3//ZH','CALSCALE:GREGORIAN','X-WR-CALNAME:我的新集放送']
    dt=lambda v:v.astimezone(utc.utc).strftime('%Y%m%dT%H%M%SZ')
    for row in rows:
        cancelled=sub.state=='paused' or row.state=='cancelled'
        uncertain=stale or row.state=='tentative'
        summary='已取消的放送日程' if cancelled else row.title+f' · 第 {row.episode} 集'+(' · 排程参考' if uncertain else ' · 预计放送')
        uid=uuid5(sub.namespace,f'{row.bangumi_id}:{row.episode}')
        lines+=['BEGIN:VEVENT',f'UID:{uid}@airing-calendar',f'SEQUENCE:{sub.revision*2+int(stale)}','DTSTAMP:'+dt(max(sub.changed_at,row.changed_at)),
                'LAST-MODIFIED:'+dt(max(sub.changed_at,row.changed_at)),'DTSTART:'+dt(row.start),'DTEND:'+dt(row.end),
                'SUMMARY:'+escape(summary),'STATUS:'+('CANCELLED' if cancelled else 'TENTATIVE' if uncertain else 'CONFIRMED'),'TRANSP:TRANSPARENT','CLASS:PRIVATE']
        if not cancelled:
            lines+=['URL:'+origin+f'/discover/{row.bangumi_id}', 'DESCRIPTION:'+escape('日本电视排程（已核验频道集合），不代表国内平台上线或本集已更新。\n频道：'+row.channel+'\n来源：'+row.source_url+'\n资料：Syoboi；Bangumi Data (CC BY 4.0)。')]
            if not uncertain and sub.reminder>=0 and row.start>=ctx.now:
                lines+=['BEGIN:VALARM','ACTION:DISPLAY',f'TRIGGER:-PT{sub.reminder}M','DESCRIPTION:'+escape('预计放送：'+row.title),'END:VALARM']
        lines+=['END:VEVENT']
    return ('\r\n'.join(fold(line) for line in [*lines,'END:VCALENDAR'])+'\r\n').encode('utf-8')


def feed(token):
    sub=Subscription.objects.select_related('user').filter(token_hash=hashlib.sha256(token.encode()).hexdigest(),state__in=('active','paused'),user__is_active=True).first()
    if not sub:raise NotFound('订阅不可用。')
    ctx=context(sub.user,sub.scope,sub.selected,timezone.now())
    if sub.fingerprint!=ctx.fingerprint:raise CalendarUnavailable()
    cutoff=ctx.now-timedelta(days=30)
    rows=list(sub.events.filter(Q(end__gte=cutoff)|Q(state='cancelled',changed_at__gte=cutoff)).order_by('start','bangumi_id','episode')[:MAX_EVENTS+1])
    if len(rows)>MAX_EVENTS:raise CalendarUnavailable()
    # Public removals and private membership are rechecked, not just the stored
    # source hash. No GET creates new ledger events or advances versions.
    allowed=set(public_catalog().filter(bangumi_id__in={r.bangumi_id for r in rows},discovery_regions__contains='|日本|',discovery_type__in=('TV','WEB'),discovery_excluded=False).values_list('bangumi_id',flat=True))
    if any(r.state!='cancelled' and (r.bangumi_id not in allowed or r.bangumi_id not in ctx.chosen) for r in rows):raise CalendarUnavailable()
    content=render(sub,rows,ctx)
    if not Subscription.objects.filter(pk=sub.pk,revision=sub.revision,token_hash=sub.token_hash,user__is_active=True).exists():raise CalendarChanged()
    return content,(sub.pk,sub.revision,sub.token_hash)
