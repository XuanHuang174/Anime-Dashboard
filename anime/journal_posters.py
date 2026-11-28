"""Durable, one-image-at-a-time Bangumi media persistence.

Network/storage IO is outside transactions. Only the final cover binding locks
the owner and private record; stale work never overwrites a newer user cover.
"""
from datetime import timedelta
from pathlib import PurePosixPath
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4
import logging

from django.conf import settings
from django.core import signing
from django.core.files.storage import default_storage
from django.db import transaction
from django.db.models import Count
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.module_loading import import_string
from rest_framework import serializers

from .models import JournalPosterJob, UserAnimeRecord
from .utils.scraper import MetadataScraper

logger=logging.getLogger(__name__)
SALT='journal.poster-repair.v1'
STATES=('pending','processing','saved','failed','skipped')
LEGACY_PROXY='bgm-img-proxy.xhcytus100.workers.dev'


def canonical(url):
    """Canonicalize only exact, server-approved image origins, never arbitrary URLs."""
    try:
        p=urlsplit(str(url or ''))
        proxy=urlsplit(str(getattr(settings,'BANGUMI_PROXY_IMAGE','') or ''))
        hosts=set(MetadataScraper.BANGUMI_OFFICIAL_IMAGE_HOSTS)|{LEGACY_PROXY}
        if proxy.hostname:hosts.add(proxy.hostname.lower())
        if p.scheme not in ('https','http') or p.hostname not in hosts or p.username or p.password or p.port not in (None,80,443):return ''
        if not p.path.startswith('/') or '..' in p.path.split('/'):return ''
        return urlunsplit(('https','lain.bgm.tv',p.path,p.query,''))
    except ValueError:return ''


def image_name(record):
    image=record.effective_anime_metadata()['poster_image']
    return image.name if image else None


def cover_fingerprint(record):
    from .import_plans import digest
    m=record.effective_anime_metadata()
    return digest([record.pk,m['poster_url'],image_name(record),record.metadata_initialized])


def record_jobs(record):
    cached=getattr(record,'_journal_poster_jobs',None)
    if cached is not None:return cached
    return list(JournalPosterJob.objects.filter(user_id=record.user_id,record_id=record.pk).order_by('-created_at','-pk'))


def preload(records,user):
    by_id={r.pk:r for r in records}
    for r in records:r._journal_poster_jobs=[]
    for job in JournalPosterJob.objects.filter(user=user,record_id__in=by_id).order_by('-created_at','-pk'):
        by_id[job.record_id]._journal_poster_jobs.append(job)
    # Portable JSON stores the displayed media URL, rather than an ImageField.
    portable={media_reference(r.effective_anime_metadata()['poster_url']) for r in records if not image_name(r)}-{''}
    assets={}
    if portable:
        try:root=urlsplit(default_storage.url('')).path.rstrip('/')+'/'
        except Exception:root=''
        keys={ref[len(root):] for ref in portable if root and ref.startswith(root)}
        for job in JournalPosterJob.objects.filter(user=user,uploaded_at__isnull=False,storage_name__in=keys).order_by('-created_at','-pk'):
            try:url=default_storage.url(job.storage_name)
            except Exception:continue
            ref=media_reference(url)
            if ref in portable:assets[ref]=job.source_url
    for r in records:r._journal_poster_assets=assets


def media_reference(url):
    """Only configured storage origins (or the local media mount) are portable."""
    try:
        p=urlsplit(str(url or ''));media=urlsplit(str(settings.MEDIA_URL))
        host=str(getattr(settings,'AWS_S3_CUSTOM_DOMAIN','') or media.netloc).removeprefix('https://').removeprefix('http://').strip('/')
        if p.username or p.password or p.scheme not in ('','http','https'):return ''
        if host and p.netloc==host:return p.path
        if not host and (not p.netloc or p.hostname in settings.ALLOWED_HOSTS) and p.path.startswith(media.path):return p.path
    except ValueError:pass
    return ''


def matching_job(record):
    name=image_name(record);fingerprint=cover_fingerprint(record);source=canonical(record.effective_anime_metadata()['poster_url'])
    for job in record_jobs(record):
        if job.uploaded_at and name==job.storage_name and source and source==canonical(job.source_url):return job
        if job.state in ('pending','processing','failed') and job.expected_cover==fingerprint:return job
    return None


def logical_url(record):
    """Resolve a proven auto-hosted image to its source, preserving custom art."""
    m=record.effective_anime_metadata()
    if not m['poster_url'] and not image_name(record):return None
    job=matching_job(record)
    if job and canonical(m['poster_url'])==canonical(job.source_url):return m['poster_url']
    if not image_name(record):
        assets=getattr(record,'_journal_poster_assets',None)
        if assets is None:
            preload([record],record.user);assets=record._journal_poster_assets
        return assets.get(media_reference(m['poster_url']))
    return None


def guard_cover(record,captured):
    """A media-only attachment keeps the original undo guard, not a false edit."""
    job=matching_job(record)
    if job:
        captured['values']['private_poster_image']=job.guard_image['value']
        captured['metadata']['poster_image']=job.guard_image['metadata']
    return captured


def queue(record,source_url,request_key,*,operation=None,batch_id=None,anchor=None):
    if not canonical(source_url):return None
    same=matching_job(record)
    if same and same.uploaded_at and image_name(record)==same.storage_name and canonical(source_url)==canonical(same.source_url):return None
    current=record.effective_anime_metadata()
    if anchor is None:
        raw=UserAnimeRecord.objects.filter(pk=record.pk).values('private_poster_image').get()['private_poster_image']
        anchor=same.guard_image if same else {'value':raw,'metadata':str(current['poster_image'] or '')}
    job,_=JournalPosterJob.objects.get_or_create(user_id=record.user_id,request_key=request_key,defaults={
        'record':record,'source_url':source_url,'expected_cover':cover_fingerprint(record),'guard_image':anchor,
        'operation':operation,'batch_id':batch_id})
    if hasattr(record,'_journal_poster_jobs'):del record._journal_poster_jobs
    return job


def anchor(record):
    same=matching_job(record)
    if same:return same.guard_image
    value=UserAnimeRecord.objects.filter(pk=record.pk).values_list('private_poster_image',flat=True).get()
    return {'value':value,'metadata':str(record.effective_anime_metadata()['poster_image'] or '')}


@transaction.atomic
def summary(user,page=1):
    from .import_plans import owner_lock
    owner_lock(user)
    query=JournalPosterJob.objects.filter(user=user)
    counts={r['state']:r['total'] for r in query.order_by().values('state').annotate(total=Count('pk'))}
    jobs=query.filter(state__in=('pending','failed','processing')).select_related('record','record__anime')[(page-1)*20:page*20]
    return {'contract':'journal.posters.v1','counts':counts,'page':page,'page_size':20,'remaining':sum(counts.get(k,0) for k in ('pending','failed','processing')),
        'jobs':[job_data(job) for job in jobs]}


def job_data(job):
    title=job.record.effective_anime_metadata()['chinese_title'] if job.record else '记录已移除'
    return {'id':str(job.pk),'record_id':job.record_id,'title':title,'state':job.state,'attempts':job.attempts,'error_code':job.error_code,
        'retry_after':max(0,int((job.lease_until-timezone.now()).total_seconds())+1) if job.state=='processing' and job.lease_until else 0,
        'reason':{'download':'海报来源暂时无法读取','storage':'媒体存储暂时不可用','changed':'海报或记录已变化，保留当前内容','removed':'记录已移除','cancelled':'原导入已撤销'}.get(job.error_code,'')}


def eligible(user,lock=False):
    from .import_plans import limit
    query=UserAnimeRecord.objects.filter(user=user).select_related('anime').order_by('pk')
    if lock:query=query.select_for_update(of=('self',))
    records=list(query[:limit()+1])
    if len(records)>limit():raise serializers.ValidationError('私人记录超过海报补存处理上限。')
    rows=[]
    for record in records:
        m=record.effective_anime_metadata()
        if not image_name(record) and canonical(m['poster_url']):
            rows.append((record,cover_fingerprint(record)))
    return rows


def repair_preview(user):
    from .import_plans import digest
    rows=eligible(user);proof=digest([(r.pk,f) for r,f in rows])
    return {'contract':'journal.posters.v1','eligible':len(rows),'token':signing.dumps({'owner':user.pk,'scope':proof},salt=SALT)}


class Repair(serializers.Serializer):
    token=serializers.CharField(max_length=2048)
    request_id=serializers.UUIDField()


@transaction.atomic
def repair(user,raw):
    from .import_plans import owner_lock,digest,PlanChanged
    if not isinstance(raw,dict) or set(raw)!={'token','request_id'}:raise serializers.ValidationError('海报补存请求无效。')
    s=Repair(data=raw);s.is_valid(raise_exception=True);data=s.validated_data
    owner_lock(user)
    previous=JournalPosterJob.objects.filter(user=user,batch_id=data['request_id'])
    if previous.exists():return {**summary(user),'job_ids':[str(pk) for pk in previous.values_list('pk',flat=True)]}
    try:proof=signing.loads(data['token'],salt=SALT,max_age=900)
    except signing.BadSignature:raise PlanChanged('海报检查已过期，请重新检查。') from None
    rows=eligible(user,lock=True)
    if proof!={'owner':user.pk,'scope':digest([(r.pk,f) for r,f in rows])}:raise PlanChanged('手账海报已变化，请重新检查后确认。')
    ids=[];new=[]
    record_ids=[r.pk for r,_ in rows]
    existing={}
    for job in JournalPosterJob.objects.filter(user=user,record_id__in=record_ids,state__in=('pending','processing','failed')).order_by('-created_at','-pk'):
        existing.setdefault((job.record_id,job.expected_cover),job)
    raw_images=dict(UserAnimeRecord.objects.filter(pk__in=record_ids,user=user).values_list('pk','private_poster_image'))
    for record,fingerprint in rows:
        job=existing.get((record.pk,fingerprint))
        if job is None:
            job=JournalPosterJob(user=user,record=record,source_url=record.effective_anime_metadata()['poster_url'],expected_cover=fingerprint,
                request_key=digest(['repair',str(data['request_id']),record.pk,fingerprint]),batch_id=data['request_id'],
                guard_image={'value':raw_images[record.pk],'metadata':''})
            new.append(job)
        ids.append(str(job.pk))
    JournalPosterJob.objects.bulk_create(new,batch_size=250)
    return {**summary(user),'job_ids':ids}


def download(url):
    first=canonical(url)
    candidates=[first]
    proxy=MetadataScraper._proxy_image_url(first)
    if proxy!=first:candidates.append(proxy)
    for candidate in candidates:
        result=MetadataScraper.download_bangumi_poster(candidate)
        if result is not None:return result
    return None


def storage_backend():
    """Bound only poster-task cloud IO, preserving the configured media backend."""
    config=settings.STORAGES['default']
    if not config['BACKEND'].startswith('storages.backends.s3'):return default_storage
    from botocore.config import Config
    options=dict(config.get('OPTIONS',{}))
    base=options.get('client_config') or Config(signature_version=options.get('signature_version',getattr(settings,'AWS_S3_SIGNATURE_VERSION',None)),
        s3={'addressing_style':options.get('addressing_style',getattr(settings,'AWS_S3_ADDRESSING_STYLE',None))})
    options['client_config']=base.merge(Config(connect_timeout=5,read_timeout=10,retries={'total_max_attempts':2}))
    return import_string(config['BACKEND'])(**options)


def run(user,job_id):
    from .import_plans import owner_lock,PlanChanged
    # Claim before IO; another request cannot start the same active attempt.
    with transaction.atomic():
        owner_lock(user);peek=get_object_or_404(JournalPosterJob,user=user,pk=job_id)
        # Record deletion must be able to SET_NULL its jobs while a worker
        # waits for that record. Always take the record lock before the job.
        record=UserAnimeRecord.objects.select_for_update(of=('self',)).filter(user=user,pk=peek.record_id).select_related('anime').first()
        job=get_object_or_404(JournalPosterJob.objects.select_for_update(),user=user,pk=job_id)
        if job.state in ('saved','skipped'):return job_data(job)
        if job.state=='processing' and job.lease_until and job.lease_until>timezone.now():raise PlanChanged('此海报正在处理，请稍后查看结果。')
        if not record or record.pk!=job.record_id or cover_fingerprint(record)!=job.expected_cover:
            job.state='skipped';job.error_code='removed' if not record else 'changed';job.save();return job_data(job)
        job.claim_id=uuid4();job.lease_until=timezone.now()+timedelta(minutes=3);job.state='processing';job.attempts+=1;job.error_code='';job.save()
        claim=job.claim_id
    failure='';stored=job.storage_name;size=job.image_size
    try:
        storage=storage_backend()
        if not (stored and size and storage.exists(stored) and storage.size(stored)==size):
            image=download(job.source_url)
            if image is None or not 0<image.size<=MetadataScraper.MAX_POSTER_BYTES:failure='download'
            else:
                size=image.size;suffix=PurePosixPath(image.name).suffix or '.jpg'
                stored=f'records/posters/imports/{user.pk}/{job.pk}{suffix}'
                # Persist the intended key before upload. A lost response can
                # discover the same completed object without downloading again.
                with transaction.atomic():
                    owner_lock(user);fresh=JournalPosterJob.objects.select_for_update().get(pk=job.pk)
                    if fresh.claim_id!=claim or fresh.state!='processing':return job_data(fresh)
                    fresh.storage_name=stored;fresh.image_size=size;fresh.save()
                image.seek(0);stored=storage.save(stored,image)
                if not storage.exists(stored) or storage.size(stored)!=size:failure='storage'
    except Exception:
        logger.exception('Journal poster IO failed job=%s',job.pk);failure='storage'
    with transaction.atomic():
        owner_lock(user);peek=JournalPosterJob.objects.get(pk=job.pk)
        record=UserAnimeRecord.objects.select_for_update(of=('self',)).filter(user=user,pk=peek.record_id).select_related('anime').first()
        fresh=JournalPosterJob.objects.select_for_update().get(pk=job.pk)
        if fresh.claim_id!=claim or fresh.state!='processing':return job_data(fresh)
        if not record or record.pk!=fresh.record_id or cover_fingerprint(record)!=fresh.expected_cover:
            fresh.state='skipped';fresh.error_code='removed' if not record else 'changed'
        elif failure:fresh.state='failed';fresh.error_code=failure
        else:
            # Never mutate the shared Anime or clear an old image on failure.
            if not record.metadata_initialized:
                record.initialize_private_metadata();record.private_poster_image.name=stored;record.save()
            else:
                record.private_poster_image.name=stored;record.save(update_fields=['private_poster_image'])
            fresh.state='saved'
        if not failure:fresh.storage_name=stored;fresh.image_size=size;fresh.uploaded_at=timezone.now()
        fresh.claim_id=None;fresh.lease_until=None;fresh.save()
        return job_data(fresh)
