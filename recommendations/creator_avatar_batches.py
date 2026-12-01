"""Durable public avatar work. All remote IO is outside short, fenced DB writes."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from datetime import timedelta
import hashlib
import json
import threading
import time
from uuid import uuid4
from django.db import transaction, close_old_connections, connections
from django.db.models import Count, Sum, F, Min, Max
from django.utils import timezone
from anime.journal_posters import storage_backend
from .creator_models import CreatorAvatarBatch as Batch, CreatorAvatarItem as Item, CreatorProfile as Profile, CreatorProfileFetch as Job
from .creator_profiles import normalize
from .creator_avatar_source import plan
from .creator_avatar_http import AvatarHTTP, AvatarError, RateGate

LEASE=timedelta(minutes=5)
FINISHED=('saved','reused','no_image','not_found','invalid')


def create(source,scope,limit=None):
    ids,summary=plan(source,scope,limit)
    with transaction.atomic():
        batch=Batch.objects.create(archive_name=source.name,archive_sha256=source.sha256,
            source_at=source.source_at,scope=scope,total=len(ids))
        Item.objects.bulk_create([Item(batch=batch,person_id=pid,position=i) for i,pid in enumerate(ids)],batch_size=1000)
    return batch,summary


def status(batch_id):
    batch=Batch.objects.get(pk=batch_id)
    counts=dict(batch.items.values('status').annotate(n=Count('pk')).values_list('status','n'))
    totals=batch.items.aggregate(downloaded_bytes=Sum('downloaded_bytes'),uploaded_bytes=Sum('uploaded_bytes'),attempts=Sum('attempts'),worker_ms=Sum('duration_ms'))
    errors=list(batch.items.exclude(error_code='').values('error_code').annotate(count=Count('pk')).order_by('-count'))
    resolved=sum(counts.get(k,0) for k in FINISHED)
    terminal_failed=batch.items.filter(status='failed',attempts__gte=3*(F('retry_round')+1)).count()
    next_due=batch.items.filter(status__in=('pending','failed'),attempts__lt=3*(F('retry_round')+1),retry_at__isnull=False).aggregate(value=Min('retry_at'))['value']
    return {'batch_id':str(batch.pk),'archive':batch.archive_name,'archive_sha256':batch.archive_sha256,
        'scope':batch.scope,'status':batch.status,'total':batch.total,'counts':counts,'resolved':resolved,'terminal_failed':terminal_failed,
        'resolved_percent':round(resolved*100/batch.total,2) if batch.total else 100,
        'elapsed_seconds':round(batch.elapsed_ms/1000,3),'errors':errors,'next_retry_at':next_due.isoformat() if next_due else None,
        **{key:value or 0 for key,value in totals.items()}}


def start(batch_id,source,retry_failed=False):
    token=uuid4();now=timezone.now()
    with transaction.atomic():
        batch=Batch.objects.select_for_update().get(pk=batch_id)
        if (batch.archive_name,batch.archive_sha256)!=(source.name,source.sha256):raise ValueError('续跑归档与原任务不一致。')
        if batch.lease_token and batch.lease_until and batch.lease_until>now:raise ValueError('任务正在运行，请勿重复启动。')
        batch.items.filter(status='running').update(status='pending')
        if retry_failed:batch.items.filter(status='failed').update(status='pending',retry_round=F('retry_round')+1)
        batch.status='running';batch.lease_token=token;batch.lease_until=now+LEASE;batch.finished_at=None
        batch.save()
    return token


def claim(item_id,token,force_failed=False):
    now=timezone.now()
    with transaction.atomic():
        item=Item.objects.select_for_update().select_related('batch').get(pk=item_id)
        if item.batch.lease_token!=token or item.status not in ('pending','failed') or item.attempts>=3*(item.retry_round+1):return None
        job,_=Job.objects.get_or_create(pk=item.person_id)
        job=Job.objects.select_for_update().get(pk=job.pk)
        if job.retry_at and job.retry_at>now and (job.status=='processing' or not force_failed and job.status=='failed'):
            item.retry_at=job.retry_at;item.status='pending';item.save(update_fields=['retry_at','status']);return None
        if Profile.objects.filter(pk=item.person_id).exclude(image_name='').exists():
            item.status='reused';item.save(update_fields=['status']);return None
        if job.status in ('no_image','not_found') and job.retry_at and job.retry_at>now:
            item.status=job.status;item.save(update_fields=['status']);return None
        item.status='running';item.attempts+=1;item.error_code='';item.save()
        job.status='processing';job.attempts+=1;job.retry_at=now+LEASE;job.save()
        return item,job.attempts


def store_image(storage,pid,content):
    content.seek(0);checksum=hashlib.sha256(content.read()).hexdigest();content.seek(0)
    key=f'creators/{pid}/avatar-v1/{checksum}.webp'
    try:
        if storage.size(key)==content.size:return key,0
    except Exception as error:
        code=getattr(error,'response',{}).get('Error',{}).get('Code')
        if not isinstance(error,FileNotFoundError) and code not in ('404','NoSuchKey','NotFound'):raise
    stored=storage.save(key,content)
    if storage.size(stored)!=content.size:raise AvatarError('upload_incomplete')
    return stored,content.size


def finish(item,token,attempt,raw,outcome,image_name='',image_url='',error='',delay=0,duration=0,downloaded=0,uploaded=0):
    now=timezone.now()
    with transaction.atomic():
        job=Job.objects.select_for_update().get(pk=item.person_id)
        if job.attempts!=attempt or job.status!='processing' or not Batch.objects.filter(pk=item.batch_id,lease_token=token).exists():return False
        if outcome in ('saved','no_image','not_found'):
            if raw:
                values,_=normalize(raw,item.batch.source_at)
                digest=hashlib.sha256(json.dumps({k:v for k,v in values.items() if k!='source_at'},sort_keys=True,default=str).encode()).hexdigest()
                row,_=Profile.objects.get_or_create(pk=item.person_id,defaults={**values,'source_digest':digest})
                row=Profile.objects.select_for_update().get(pk=row.pk)
                if row.person_type!=values['person_type']:raise AvatarError('identity_type_changed')
                # Avatar work never replaces a newer name/biography or removes an old image.
                if row.image_name:
                    outcome='reused'  # Another writer filled the empty avatar during IO.
                elif image_name:
                    row.image_name=image_name;row.image_source_url=image_url;row.revision+=1
                    row.save(update_fields=['image_name','image_source_url','revision','updated_at'])
            retry=now+timedelta(days=30)
        else:
            retry=now+timedelta(seconds=max(delay,10*2**min(item.attempts-3*item.retry_round-1,2)))
        job.status='saved' if outcome=='reused' else outcome if outcome!='invalid' else 'failed';job.retry_at=retry;job.save(update_fields=['status','retry_at','updated_at'])
        Item.objects.filter(pk=item.pk,status='running').update(status=outcome,error_code=error,retry_at=retry,
            duration_ms=F('duration_ms')+duration,downloaded_bytes=F('downloaded_bytes')+downloaded,uploaded_bytes=F('uploaded_bytes')+uploaded)
    return True


def execute(item_id,token,source,http,storage,force_failed=False):
    close_old_connections();started=time.monotonic();claimed=None;downloaded=uploaded=0
    try:
        claimed=claim(item_id,token,force_failed)
        if claimed is None:return
        item,attempt=claimed
        try:raw=source.raw(item.person_id)
        except (ValueError,KeyError,TypeError):
            finish(item,token,attempt,None,'invalid',error='invalid_archive_person');return
        state,url=http.lookup(item.person_id)
        name=''
        if state=='image':
            content,downloaded=http.image(url,raw['type'])
            name,uploaded=store_image(storage,item.person_id,content)
            state='saved'
        finish(item,token,attempt,raw if state!='not_found' else None,state,name,url,
            duration=int((time.monotonic()-started)*1000),downloaded=downloaded,uploaded=uploaded)
    except Exception as error:
        if claimed is None:raise
        if claimed:
            item,attempt=claimed
            finish(item,token,attempt,None,'failed',error=error.code if isinstance(error,AvatarError) else type(error).__name__,
                delay=error.delay if isinstance(error,AvatarError) else 0,duration=int((time.monotonic()-started)*1000),downloaded=downloaded,uploaded=uploaded)


def run(batch_id,source,workers=3,interval=0.4,retry_failed=False,progress=lambda data:None):
    if not 1<=workers<=4 or not 0.25<=interval<=10:raise ValueError('并发数须为 1–4，API 间隔须为 0.25–10 秒。')
    token=start(batch_id,source,retry_failed);started=time.monotonic();last=started
    gate=RateGate(interval);local=threading.local();clients=[];lock=threading.Lock()
    # A fresh process must also honor the persisted Retry-After, including after
    # an explicit retry. Never erase cooldowns by restarting a batch.
    cooldown=Item.objects.filter(error_code__in=('upstream_429','upstream_cooldown'),retry_at__gt=timezone.now()).aggregate(value=Max('retry_at'))['value']
    if cooldown:gate.cooldown((cooldown-timezone.now()).total_seconds())
    def work(item_id):
        if not hasattr(local,'http'):
            local.http=AvatarHTTP(gate);local.storage=storage_backend()
            connection=connections['default']
            connection.settings_dict={**connection.settings_dict,'CONN_MAX_AGE':300}
            with lock:clients.append(local.http)
        execute(item_id,token,source,local.http,local.storage,retry_failed)
    pending={};ready_queue=deque();interrupted=False;fatal=None
    try:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            try:
                while True:
                    now=timezone.now()
                    if not Batch.objects.filter(pk=batch_id,lease_token=token).exists():raise ValueError('任务租约已变化。')
                    if len(pending)<workers and not gate.remaining():
                        if not ready_queue:
                            queued=Item.objects.filter(batch_id=batch_id,status__in=('pending','failed'),attempts__lt=3*(F('retry_round')+1)).exclude(pk__in=pending.values())
                            from django.db.models import Q
                            ready_queue.extend(queued.filter(Q(retry_at__isnull=True)|Q(retry_at__lte=now)).values_list('pk',flat=True)[:100])
                        while ready_queue and len(pending)<workers:
                            item_id=ready_queue.popleft();pending[pool.submit(work,item_id)]=item_id
                    if not pending:
                        if gate.remaining()>60:break
                        due=Item.objects.filter(batch_id=batch_id,status__in=('pending','failed'),attempts__lt=3*(F('retry_round')+1)).order_by('retry_at').first()
                        if not due or due.retry_at and (due.retry_at-now).total_seconds()>60:break
                        time.sleep(1)
                    else:
                        completed,_=wait(pending,timeout=1,return_when=FIRST_COMPLETED)
                        for future in completed:
                            del pending[future];future.result()
                    if time.monotonic()-last>=15:
                        checkpoint=time.monotonic()
                        Batch.objects.filter(pk=batch_id,lease_token=token).update(lease_until=timezone.now()+LEASE,
                            elapsed_ms=F('elapsed_ms')+int((checkpoint-last)*1000))
                        last=checkpoint
                        snapshot=status(batch_id);snapshot['current_run_seconds']=round(time.monotonic()-started,1);progress(snapshot)
            finally:
                wait(pending)
                barrier=threading.Barrier(workers)
                def cleanup():
                    connections.close_all()
                    try:barrier.wait(timeout=30)
                    except threading.BrokenBarrierError:pass
                for future in [pool.submit(cleanup) for _ in range(workers)]:future.result()
    except KeyboardInterrupt:interrupted=True
    except Exception as error:interrupted=True;fatal=type(error).__name__
    finally:
        for client in clients:client.close()
        retryable=Item.objects.filter(batch_id=batch_id,status__in=('pending','running')).exists() or Item.objects.filter(batch_id=batch_id,status='failed',attempts__lt=3*(F('retry_round')+1)).exists()
        Batch.objects.filter(pk=batch_id,lease_token=token).update(status='paused' if interrupted or retryable else 'complete',
            lease_token=None,lease_until=None,elapsed_ms=F('elapsed_ms')+int((time.monotonic()-last)*1000),finished_at=None if interrupted or retryable else timezone.now())
    result=status(batch_id)
    if fatal:result['fatal_error']=fatal
    return result
