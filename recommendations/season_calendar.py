"""Validated public source publication. Never fetch on public GET or send notices."""
from datetime import timedelta, timezone as utc
import hashlib
import json
import re
from django.db import transaction
from django.utils import timezone
from .catalog_refresh import digest
from .season_models import SeasonCalendarSnapshot, SeasonCalendarState

POLICY = 'bangumi.source-weekdays.c2.v1'
SOURCE = 'https://api.bgm.tv/calendar'
MAX_AGE = timedelta(hours=72)


def normalize_calendar(payload):
    if not isinstance(payload, list) or len(payload) != 7:
        raise ValueError('需要完整的七日来源表。')
    days, identities, conflicts, invalid, duplicates = set(), {}, set(), 0, 0
    for group in payload:
        weekday = group.get('weekday') if isinstance(group, dict) else None
        day = weekday.get('id') if isinstance(weekday, dict) else None
        items = group.get('items') if isinstance(group, dict) else None
        if type(day) is not int or day not in range(1,8) or day in days or not isinstance(items,list) or len(items)>2000:
            raise ValueError('来源星期或条目数量无效。')
        days.add(day)
        for row in items:
            if (not isinstance(row,dict) or row.get('type') != 2 or type(row.get('id')) is not int
                or not 1 <= row['id'] <= 2147483647):
                invalid += 1; continue
            identity=row['id']
            if row.get('air_weekday') not in (None,0,day): conflicts.add(identity)
            if identity in identities:
                duplicates += 1
                if identities[identity] != day: conflicts.add(identity)
            else: identities[identity]=day
    if not identities or len(identities)>5000: raise ValueError('来源表为空或超出处理上限。')
    entries=[{'bangumi_id':identity,'weekday':day} for identity,day in sorted(identities.items()) if identity not in conflicts]
    if not entries: raise ValueError('来源星期全部存在冲突。')
    return entries, {'source_anime':len(identities),'conflicting_ids':sorted(conflicts),'invalid_rows':invalid,'duplicate_rows':duplicates}


def snapshot_body(payload, raw_sha256, observed_at):
    if not re.fullmatch('[a-f0-9]{64}',raw_sha256 or '') or timezone.is_naive(observed_at):
        raise ValueError('需要固定来源摘要和带时区的取样时间。')
    observed_at=observed_at.astimezone(utc.utc)
    if observed_at > timezone.now()+timedelta(minutes=5): raise ValueError('来源取样时间不能来自未来。')
    entries,diagnostics=normalize_calendar(payload)
    body={'observed_at':observed_at.isoformat(),'raw_sha256':raw_sha256,'entries':entries,'diagnostics':diagnostics,'policy':POLICY}
    return {'id':digest(body),**body}


@transaction.atomic
def publish_calendar(body):
    from datetime import datetime
    expected={key:value for key,value in body.items() if key!='id'}
    if body.get('id') != digest(expected) or body.get('policy') != POLICY:
        raise ValueError('来源计划内容已变化。')
    at=datetime.fromisoformat(body['observed_at'])
    if timezone.is_naive(at) or at > timezone.now()+timedelta(minutes=5): raise ValueError('来源时间无效。')
    SeasonCalendarState.objects.get_or_create(pk=1)
    state=SeasonCalendarState.objects.select_for_update(of=('self',)).select_related('current').get(pk=1)
    if state.current and (state.current.observed_at > at or state.current.observed_at == at and state.current_id != body['id']):
        raise ValueError('不能回退或替换同一时刻的来源观察。')
    row,created=SeasonCalendarSnapshot.objects.get_or_create(pk=body['id'],defaults={**expected,'observed_at':at})
    actual={'observed_at':row.observed_at.astimezone(utc.utc).isoformat(),'raw_sha256':row.raw_sha256,'entries':row.entries,'diagnostics':row.diagnostics,'policy':row.policy}
    if actual != expected: raise ValueError('已保存的不可变来源内容不同。')
    changed=state.current_id != row.pk
    if changed:
        state.current=row;state.revision+=1;state.save(update_fields=('current','revision'))
    return {'changed':changed,'revision':state.revision,'snapshot':row.pk,'entries':len(row.entries)}


def observe_response(payload, raw, observed_at=None):
    """Trusted existing daily source reader may reuse its successful download."""
    if not isinstance(raw,bytes) or len(raw)>16*1024**2: raise ValueError('来源数据超限。')
    return publish_calendar(snapshot_body(payload,hashlib.sha256(raw).hexdigest(),observed_at or timezone.now()))


def source_state(now):
    state=SeasonCalendarState.objects.select_related('current').filter(pk=1).first()
    if not state or not state.current:
        return {'status':'missing','observed_at':None,'revision':0,'snapshot':None,'entries':[]}
    row=state.current
    body={'observed_at':row.observed_at.astimezone(utc.utc).isoformat(),'raw_sha256':row.raw_sha256,'entries':row.entries,'diagnostics':row.diagnostics,'policy':row.policy}
    if digest(body)!=row.pk or row.policy!=POLICY: raise ValueError('来源观察校验失败。')
    age=now-row.observed_at
    status='fresh' if timedelta(minutes=-5)<=age<=MAX_AGE else 'stale'
    return {'status':status,'observed_at':row.observed_at.isoformat(),'revision':state.revision,'snapshot':row.pk,
            'entries':row.entries if status=='fresh' else []}
