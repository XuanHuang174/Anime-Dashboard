"""Explicit bounded person ingestion. Browsing never waits for upstream HTTP."""
import json
from datetime import timedelta
from urllib.parse import urlsplit
import requests
from django.db import transaction
from django.db.models import Count
from django.utils import timezone
from anime.utils.scraper import MetadataScraper
from .creator_models import CreatorFollow, CreatorProfileFetch
from .credits_models import CreditsPerson
from .creator_profiles import publish


def project(raw, person_id):
    if not isinstance(raw, dict) or type(raw.get('id')) is not int or raw['id'] != person_id:
        raise ValueError('来源人物编号不匹配。')
    aliases = []
    for field in raw.get('infobox', []):
        if field.get('key') != '别名': continue
        value = field.get('value')
        if isinstance(value, str): aliases.append(value)
        elif isinstance(value, list):
            aliases.extend(v['v'] for v in value if isinstance(v, dict) and isinstance(v.get('v'), str))
    images = raw.get('images') or {}
    image = images.get('large') or images.get('medium') or ''
    if image and urlsplit(image).path.lower().startswith(('/img/no_icon', '/img/no_image')): image = ''
    return {'id': raw['id'], 'type': raw['type'], 'name': raw['name'], 'career': raw.get('career', []),
            'aliases': list(dict.fromkeys(aliases))[:100], 'summary': raw.get('summary', ''), 'image_url': image}


def fetch(person_id):
    # Fixed official origin and no redirects prevent arbitrary URLs from data.
    with requests.get(f'https://api.bgm.tv/v0/persons/{person_id}',
            headers={'User-Agent': MetadataScraper.USER_AGENT, 'Accept': 'application/json'},
            timeout=(5, 15), stream=True, allow_redirects=False) as response:
        if response.status_code != 200: raise ValueError(f'upstream_http_{response.status_code}')
        body = bytearray()
        for part in response.iter_content(65536):
            body.extend(part)
            if len(body) > 2 * 1024 * 1024: raise ValueError('人物资料超过读取上限。')
    return project(json.loads(body), person_id)


def candidates(limit, explicit=(), force=False):
    now = timezone.now()
    excluded = [] if force else list(CreatorProfileFetch.objects.filter(retry_at__gt=now).values_list('person_id', flat=True))
    if explicit: return [v for v in dict.fromkeys(explicit) if v not in excluded][:limit]
    # Followed identities first; next fill popular source identities. Repeated
    # batches skip completed/no-image work for 30 days and defer failed retries.
    followed = list(CreatorFollow.objects.exclude(person_id__in=excluded).order_by('person_id').values_list('person_id', flat=True).distinct()[:limit])
    remaining = limit - len(followed)
    popular = CreditsPerson.objects.filter(person_type__in=(1,2), creditsassertion__source_eligible=True,
        creditsassertion__observation__kind__in=('studio','voice_actor'), creditsassertion__source_code__in=(0,67)
    ).exclude(person_id__in=[*excluded,*followed]).values('person_id').annotate(uses=Count('pk')).order_by('-uses','person_id')[:remaining]
    return followed + [r['person_id'] for r in popular]


def acquire(person_id, *, force=False):
    now = timezone.now()
    with transaction.atomic():
        job, _ = CreatorProfileFetch.objects.get_or_create(person_id=person_id)
        job = CreatorProfileFetch.objects.select_for_update().get(pk=person_id)
        if not force and job.retry_at and job.retry_at > now: return {'person_id':person_id,'status':'deferred'}
        job.status='processing';job.attempts+=1;job.retry_at=now+timedelta(minutes=5);job.save()
        attempt=job.attempts
    try:
        raw=fetch(person_id)
        result=publish(raw, timezone.now(), with_image=True)
        success=result['image_status'] != 'failed'
        status='saved' if success and raw['image_url'] else 'no_image' if success else 'failed'
    except Exception as error:
        # Do not log exception messages: transport errors may contain credentials.
        result={'person_id':person_id,'error_type':type(error).__name__};status='failed'
    CreatorProfileFetch.objects.filter(pk=person_id,attempts=attempt,status='processing').update(status=status,
        retry_at=timezone.now()+ (timedelta(days=30) if status in ('saved','no_image') else timedelta(minutes=min(1440,5*2**min(attempt,8)))),updated_at=timezone.now())
    return {**result,'fetch_status':status}
