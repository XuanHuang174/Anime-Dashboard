"""Explicit current-state journal entries, with no inferred watching dates."""
import hashlib
import json
from decimal import Decimal, InvalidOperation
from uuid import UUID
from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from anime.models import UserAnimeRecord, DiscoveryEntryOperation
from .discovery_journal import DiscoveryJournalView
from .discovery_views import public_catalog
from .resolution import resolved_records
from .want import add_want, WantConflict

VERSION = 'discovery-entry.e3.v1'
STATES = ('plan', 'watching', 'completed', 'on_hold')


def find_record(user, identity, lock=False):
    rows = resolved_records(user, bangumi_ids=[identity], include_profile=False, max_rows=1000)
    priority = {'completed':4, 'watching':3, 'plan':2, 'on_hold':1}
    matches = sorted((r for r in rows if r['resolved_bangumi_id'] == identity), key=lambda r: (-priority.get(r['watch_status'],0), r['pk']))
    if not matches:
        return None
    query = UserAnimeRecord.objects.select_for_update() if lock else UserAnimeRecord.objects
    return query.filter(user=user, pk=matches[0]['pk']).first()


def payload(user, identity, record, replayed=False):
    return {'version':VERSION, 'owner_id':user.pk, 'bangumi_id':identity, 'replayed':replayed,
        'record':None if not record else {'id':record.pk, 'watch_status':record.watch_status,
            'watched_eps':record.watched_eps, 'total_eps':record.total_eps,
            'personal_score':str(record.personal_score) if record.personal_score is not None else None,
            'watch_revision':record.watch_revision, 'updated_at':record.updated_at.isoformat()}}


def validate(raw):
    required = {'operation_id','expected_record_id','expected_revision','expected_updated_at','watch_status'}
    if not isinstance(raw,dict) or not required <= set(raw) or set(raw)-required-{'watched_eps','total_eps','personal_score'}:
        raise ValidationError('收录操作字段不正确。')
    if raw['watch_status'] not in STATES:
        raise ValidationError('请选择观看状态。')
    try:
        operation = UUID(str(raw['operation_id']))
    except (ValueError,TypeError):
        raise ValidationError('操作标识不正确。') from None
    expected = raw['expected_record_id']
    if (expected is not None and (type(expected) is not int or expected < 1)
        or type(raw['expected_revision']) is not int or raw['expected_revision'] < 0
        or not isinstance(raw['expected_updated_at'],str) or len(raw['expected_updated_at'])>50):
        raise ValidationError('请先读取本人当前的手账状态。')
    values = {'watch_status':raw['watch_status']}
    for key in ('watched_eps','total_eps'):
        if key in raw:
            if type(raw[key]) is not int or not 0 <= raw[key] <= 10000:
                raise ValidationError('集数须为 0 至 10000 的整数；未知总集数可留空。')
            values[key] = raw[key]
    if 'personal_score' in raw:
        value = raw['personal_score']
        try:
            if value is None:
                values['personal_score'] = None
            else:
                if not isinstance(value,str) or len(value)>5:
                    raise ValueError()
                score = Decimal(value)
                if not score.is_finite() or not 0 <= score <= 10 or score.as_tuple().exponent < -1:
                    raise ValueError()
                values['personal_score'] = score
        except (InvalidOperation,ValueError):
            raise ValidationError('评分请填写 0 至 10 分，最多一位小数，或留空。') from None
    return operation,values


class DiscoveryEntryView(DiscoveryJournalView):
    http_method_names = ['get','post','head','options']

    def get(self,request,bangumi_id):
        if request.query_params:
            raise ValidationError('收录状态不接受额外参数。')
        if not public_catalog().filter(bangumi_id=bangumi_id).exists():
            from rest_framework.exceptions import NotFound
            raise NotFound('作品已不在当前公开范围。')
        return Response(payload(request.user,bangumi_id,find_record(request.user,bangumi_id)))

    @transaction.atomic
    def post(self,request,bangumi_id):
        if request.query_params:
            raise ValidationError('收录操作不接受附加参数。')
        operation,values = validate(request.data)
        digest = hashlib.sha256(json.dumps(request.data,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        if not get_user_model().objects.select_for_update().filter(pk=request.user.pk,is_active=True).exists():
            from rest_framework.exceptions import NotFound
            raise NotFound('账号不可用。')
        prior = DiscoveryEntryOperation.objects.filter(user=request.user,operation_id=operation).first()
        if prior:
            if prior.request_hash != digest or prior.bangumi_id != bangumi_id:
                raise WantConflict('entry_changed','原操作内容不一致，请重新读取。')
            return Response(payload(request.user,bangumi_id,find_record(request.user,bangumi_id),True))
        if not public_catalog().select_for_update().filter(bangumi_id=bangumi_id).exists():
            from rest_framework.exceptions import NotFound
            raise NotFound('作品已不在当前公开范围。')
        record = find_record(request.user,bangumi_id,True)
        raw = request.data
        if (record.pk if record else None) != raw['expected_record_id'] or (record.watch_revision if record else 0) != raw['expected_revision'] or (record.updated_at.isoformat() if record else '') != raw['expected_updated_at']:
            raise WantConflict('entry_changed','手账已在别处变化，请重新读取；本次没有覆盖已有资料。')
        progress = values.get('watched_eps',record.watched_eps if record else 0)
        total = values.get('total_eps',record.total_eps if record else 0)
        if total and progress>total:
            raise ValidationError('已看集数不能超过已知总集数。')
        if record is None:
            result = add_want(user=request.user,bangumi_id=bangumi_id,initial=values)
            if not result['created']:
                raise WantConflict('entry_changed','发现已有手账，请先核对当前记录。')
            record = UserAnimeRecord.objects.get(user=request.user,pk=result['record_id'])
        else:
            changed=[key for key,value in values.items() if getattr(record,key)!=value]
            if changed:
                for key in changed:
                    setattr(record,key,values[key])
                record.save(update_fields=[*changed,'updated_at'])
        DiscoveryEntryOperation.objects.create(user=request.user,operation_id=operation,request_hash=digest,bangumi_id=bangumi_id)
        record.refresh_from_db()
        return Response(payload(request.user,bangumi_id,record))

    def finalize_response(self,request,response,*args,**kwargs):
        response['Cache-Control']='private, no-store, max-age=0'
        response['Vary']='Authorization, Cookie'
        return super().finalize_response(request,response,*args,**kwargs)
