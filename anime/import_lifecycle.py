"""Owner-scoped task recovery, conditional undo and private result downloads."""
import json
from datetime import timedelta
from uuid import uuid4

from django.db import transaction
from django.http import JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers

from . import import_plans as p
from .models import (JournalImportPlan,JournalImportOperation,JournalSyncBaseline,
                     UserAnimeRecord,UserAnimeTag,WatchPlan,CurationEntry)

UNDO_DAYS=7


def capture(record):
    return p.json_value({'values':UserAnimeRecord.objects.filter(pk=record.pk).values().get(),
        'metadata':record.effective_anime_metadata(),'plan':WatchPlan.objects.filter(record=record).values().first()})


def guard(record):
    from recommendations.resolution import resolved_records
    identity=next(iter(resolved_records(record.user,record_id=record.pk)),None)
    from .journal_posters import guard_cover
    return p.digest([guard_cover(record,capture(record)),identity,
        list(record.watch_rounds.order_by('number').values()),list(record.watch_events.order_by('revision').values()),
        list(UserAnimeTag.objects.filter(record=record).order_by('name').values()),
        list(CurationEntry.objects.filter(record=record).order_by('pk').values())])


def baseline_value(user,uid,sid):
    row=JournalSyncBaseline.objects.filter(user=user,source_uid=uid,subject_id=sid).first()
    return p.json_value({'record_id':row.record_id,'source_values':row.source_values,'local_values':row.local_values,'updated_at':row.updated_at}) if row else None


def operation_data(operation):
    return {'operation_id':str(operation.operation_id),'created_at':operation.created_at.isoformat(),
        'undo_until':(operation.created_at+timedelta(days=UNDO_DAYS)).isoformat(),
        'can_undo':bool(operation.undo_state) and not operation.undo_id and operation.created_at+timedelta(days=UNDO_DAYS)>timezone.now(),
        'receipt':operation.receipt,'undo_receipt':operation.undo_receipt or None}


class DraftChoice(p.Strict):
    item_id=serializers.UUIDField()
    action=serializers.ChoiceField(choices=('create','source','fill-empty','keep'))
    fields=serializers.ListField(child=serializers.ChoiceField(choices=p.FIELDS),max_length=len(p.FIELDS),default=list)
    clear_fields=serializers.ListField(child=serializers.ChoiceField(choices=p.FIELDS),max_length=len(p.FIELDS),default=list)
    conflict_fields=serializers.ListField(child=serializers.ChoiceField(choices=p.FIELDS),max_length=len(p.FIELDS),default=list)

    def validate(self,data):
        if any(len(set(data[k]))!=len(data[k]) for k in ('fields','clear_fields','conflict_fields')) or (set(data['clear_fields'])|set(data['conflict_fields']))-set(data['fields']):raise serializers.ValidationError('草稿字段重复或确认不属于所选字段。')
        if data['action'] in ('keep','create') and any(data[k] for k in ('fields','clear_fields','conflict_fields')):raise serializers.ValidationError('保留和新增不接受字段覆盖。')
        return data


class Control(p.Strict):
    action=serializers.ChoiceField(choices=('pause','resume','draft','prepare','resolve','refresh','match'))
    revision=serializers.IntegerField(min_value=0)
    choices=DraftChoice(many=True,max_length=50,required=False)
    request=serializers.DictField(required=False)
    item_ids=serializers.ListField(child=serializers.UUIDField(),min_length=1,max_length=20,required=False)
    operation_id=serializers.UUIDField(required=False)
    item_id=serializers.UUIDField(required=False)
    record_id=serializers.IntegerField(min_value=1,required=False)

    def validate(self,data):
        allowed={'draft':{'choices'},'prepare':{'request'},'refresh':{'item_ids'},'resolve':{'operation_id'},'match':{'item_id','record_id'}}.get(data['action'],set())
        if set(data)-{'action','revision'}-allowed or allowed-set(data):raise serializers.ValidationError('任务操作包含缺失或不适用的字段。')
        return data


@transaction.atomic
def control(user,plan_id,raw):
    serializer=Control(data=raw);serializer.is_valid(raise_exception=True);data=serializer.validated_data
    p.owner_lock(user);plan=get_object_or_404(JournalImportPlan.objects.select_for_update(),user=user,pk=plan_id)
    action=data['action']
    if action=='resolve':
        operation=plan.operations.filter(operation_id=data['operation_id']).first()
        if operation:return {**p.plan_data(plan),'resolved':operation.receipt,'not_applied':False}
        if data['revision']!=plan.revision or plan.pending and plan.pending['operation_id']!=str(data['operation_id']):raise p.PlanChanged()
        plan.pending={};plan.revision+=1;plan.save(update_fields=['pending','revision'])
        return {**p.plan_data(plan),'resolved':None,'not_applied':True}
    if action=='prepare' and plan.pending and p.digest(plan.pending)==p.digest(data['request']):return p.plan_data(plan)
    # Pause is conservative and may race a source fetch already committing.
    # It never overwrites a draft or journal value; resume still checks version.
    if data['revision']!=plan.revision and action!='pause':raise p.PlanChanged()
    if plan.pending:raise p.PlanChanged('请先核对待确认的原应用。')
    if action=='pause':
        if not plan.paused:plan.paused=True;plan.revision+=1
    elif action=='resume':
        p.active(plan)
        if plan.paused:plan.paused=False;plan.revision+=1
    elif action=='draft':
        p.active(plan);choices=data['choices'];ids=[d['item_id'] for d in choices]
        if len(ids)!=len(set(ids)) or plan.items.filter(pk__in=ids,applied=False).exclude(kind__in=('failed','needs_review')).count()!=len(ids):raise serializers.ValidationError('草稿作品不属于本人的可处理方案。')
        plan.draft=p.json_value(choices);plan.revision+=1
    elif action=='prepare':
        p.active(plan);request=p.Apply(data=data['request']);request.is_valid(raise_exception=True)
        if request.validated_data['revision']!=plan.revision or plan.paused or plan.status!='ready':raise p.PlanChanged()
        from django.core import signing
        try:proof=signing.loads(request.validated_data['token'],salt=p.SALT,max_age=900)
        except signing.BadSignature:raise p.PlanChanged('确认依据已过期，请重新读取方案。') from None
        if proof!={'owner':user.pk,'plan':str(plan.pk),'revision':plan.revision}:raise p.PlanChanged()
        if len(json.dumps(data['request'],ensure_ascii=False).encode())>65536:raise serializers.ValidationError('应用请求过大。')
        if plan.operations.filter(operation_id=request.validated_data['operation_id']).exists():raise p.PlanChanged('该操作已经应用，请重新读取回执。')
        plan.pending=data['request']
    elif action in ('refresh','match'):
        p.active(plan)
        if plan.paused or plan.status!='ready':raise p.PlanChanged()
        ids=data['item_ids'] if action=='refresh' else [data['item_id']];items=list(plan.items.filter(pk__in=ids,applied=False))
        if len(items)!=len(set(ids)) or len(ids)!=len(set(ids)):raise serializers.ValidationError('请选择本人的未处理方案项。')
        records,identities=p.context(user,lock=True)
        changed=set()
        if action=='match':
            item=items[0]
            if item.kind!='needs_review' or not item.source:raise p.PlanChanged()
            _,kind,report,binding=p.comparison(user,plan.source_uid,item.source,records,identities)
            allowed={row['record_id'] for row in report.get('candidates',[]) if row.get('can_match')}
            if kind!='needs_review' or binding!=item.binding or data['record_id'] not in allowed:raise p.PlanChanged('候选作品或身份已变化，请刷新本页后重新确认。')
            record=next(r for r in records if r.pk==data['record_id'])
            record.verified_bangumi_id=item.source['subject_id']
            record.save(update_fields=['verified_bangumi_id'])
            records,identities=p.context(user,lock=True)
        for item in items:
            if not item.source:continue
            if item.kind=='failed':continue
            record,kind,report,binding=p.comparison(user,plan.source_uid,item.source,records,identities)
            if binding!=item.binding or kind!=item.kind:changed.add(str(item.pk))
            item.record=record;item.kind=kind;item.comparison=p.json_value(report);item.binding=binding;item.save()
        # Recalculate exact persisted payload bounds, never silently drop fields.
        size=sum(len(json.dumps([row.source,row.comparison],ensure_ascii=False).encode()) for row in plan.items.all())
        if size>p.MAX_BYTES:raise serializers.ValidationError('更新后的差异超过 5MB，请重新读取较少的作品。')
        plan.payload_bytes=size;plan.draft=[d for d in plan.draft if d['item_id'] not in changed];plan.revision+=1
    plan.save()
    return {**p.plan_data(plan),'retained_draft':plan.draft}


def list_plans(user,query):
    if set(query)-{'page'} or any(len(query.getlist(k))!=1 for k in query):raise serializers.ValidationError('任务分页无效。')
    try:page=int(query.get('page',1));assert 1<=page<=10000
    except (ValueError,AssertionError):raise serializers.ValidationError('任务分页无效。') from None
    rows=JournalImportPlan.objects.filter(user=user,created_at__gte=timezone.now()-timedelta(days=30))
    return {'contract_version':p.CONTRACT,'page':page,'page_size':10,'count':rows.count(),
        'results':[{**p.plan_data(row),'has_draft':bool(row.draft),'has_pending':bool(row.pending)} for row in rows[(page-1)*10:page*10]]}


class Undo(p.Strict):
    operation_id=serializers.UUIDField()
    undo_id=serializers.UUIDField()


@transaction.atomic
def undo_operation(user,plan_id,raw):
    serializer=Undo(data=raw);serializer.is_valid(raise_exception=True);data=serializer.validated_data
    p.owner_lock(user);plan=get_object_or_404(JournalImportPlan.objects.select_for_update(),pk=plan_id,user=user)
    operation=get_object_or_404(plan.operations.select_for_update(),operation_id=data['operation_id'])
    if operation.undo_id:
        if operation.undo_id!=data['undo_id']:raise p.PlanChanged('该批次已完成条件撤销，请核对原回执。')
        return {**operation.undo_receipt,'replayed':True}
    if plan.pending:raise p.PlanChanged('请先核对待确认的应用。')
    if not operation.undo_state or operation.created_at+timedelta(days=UNDO_DAYS)<=timezone.now():raise p.PlanChanged('本批次已超出七天条件撤销范围。')
    ids=[s['record_id'] for s in operation.undo_state]
    records={r.pk:r for r in UserAnimeRecord.objects.select_for_update(of=('self',)).filter(user=user,pk__in=ids).select_related('anime').order_by('pk')}
    results=[]
    from .watch_history import execute,watch_observation
    from .watch_plans import FIELDS,lock_queue,bump
    from .signals import suppress_showcase_cleanup
    for saved in operation.undo_state:
        record=records.get(saved['record_id']);reason=''
        if not record:reason='记录已删除或恢复重建，保留现状。'
        elif guard(record)!=saved['after']:reason='应用后记录、身份、历程、计划或片单已变化，保留后续修改。'
        elif baseline_value(user,plan.source_uid,saved['subject_id'])!=saved['baseline_after']:reason='同步基线已变化，保留后续确认。'
        elif saved['created'] and (record.anime.is_active or record.watch_events.exists() or record.watch_rounds.exists() or WatchPlan.objects.filter(record=record).exists() or CurationEntry.objects.filter(record=record).exists()):reason='新增作品已有公开或关联记录，保留现状。'
        if reason:
            results.append({'record_id':saved['record_id'],'status':'skipped','reason':reason});continue
        from .models import JournalPosterJob
        JournalPosterJob.objects.filter(operation=operation,record=record,state__in=('pending','processing','failed')).update(state='skipped',error_code='cancelled',claim_id=None,lease_until=None)
        if saved['created']:
            with suppress_showcase_cleanup():record.delete()
            status='removed'
        else:
            before=saved['before']['values']
            if record.watch_revision!=before['watch_revision']:
                execute(record.pk,user,{'action':'undo','version':record.watch_revision,'target_revision':record.watch_revision,'operation_id':str(uuid4())})
                record.refresh_from_db()
            for key in saved['fields']:
                field='private_'+key if key in p.METADATA else key
                setattr(record,field,before[field])
            if 'poster_url' in saved['fields']:record.private_poster_image=before['private_poster_image']
            if not before['metadata_initialized']:
                for key,value in saved['before']['metadata'].items():setattr(record,'private_'+key,value)
            # Never rewind ledger versions; the history undo above appends evidence.
            if saved['fields']:
                with watch_observation('import_undo'):record.save()
            old_plan=saved['before']['plan']
            if old_plan and WatchPlan.objects.filter(record=record).values(*FIELDS).first()!={k:old_plan[k] for k in FIELDS}:
                queue=lock_queue(user.pk)
                WatchPlan.objects.filter(record=record).update(**{k:old_plan[k] for k in FIELDS},updated_at=timezone.now())
                if queue:bump(queue)
            status='restored'
        old=saved['baseline_before'];query=JournalSyncBaseline.objects.filter(user=user,source_uid=plan.source_uid,subject_id=saved['subject_id'])
        if old:query.update(**old)
        else:query.delete()
        results.append({'record_id':saved['record_id'],'status':status,'reason':''})
    plan.revision+=1;plan.draft=[];plan.save(update_fields=['revision','draft'])
    result={'contract_version':p.CONTRACT,'plan_id':str(plan.pk),'operation_id':str(operation.operation_id),'undo_id':str(data['undo_id']),'revision':plan.revision,'results':results,'replayed':False}
    operation.undo_id=data['undo_id'];operation.undo_receipt=result;operation.save(update_fields=['undo_id','undo_receipt'])
    return result


@transaction.atomic
def result_report(user,plan_id,query):
    if set(query)-{'include_private'} or any(len(query.getlist(k))!=1 for k in query) or query.get('include_private','false') not in ('false','true'):raise serializers.ValidationError('下载选项无效。')
    p.owner_lock(user);plan=get_object_or_404(JournalImportPlan,user=user,pk=plan_id);private=query.get('include_private')=='true'
    rows=[]
    for item in plan.items.all():
        row={'position':item.position,'subject_id':item.subject_id,'title':item.source.get('values',{}).get('chinese_title',''),'kind':item.kind,'applied':item.applied,
            'fields':[{'field':f['field'],'change_type':f.get('change_type','first_review'),'changed':f['changed']} for f in item.comparison.get('fields',[])]}
        if private:row['comparison']=item.comparison;row['source']=item.source
        rows.append(row)
    data={'contract_version':p.CONTRACT,'plan':p.plan_data(plan),'includes_private_values':private,'items':rows,
          'operations':[operation_data(op) for op in plan.operations.order_by('created_at','pk')]}
    data['plan'].pop('token',None)
    encoded=json.dumps(data,ensure_ascii=False,default=str)
    if len(encoded.encode())>20*1024*1024:raise serializers.ValidationError('完整报告超过 20MB，请取消私人字段值选项后下载摘要。')
    response=JsonResponse(data,json_dumps_params={'ensure_ascii':False},headers={'Content-Disposition':f'attachment; filename="bangumi-import-{plan.pk}.json"'})
    return response
