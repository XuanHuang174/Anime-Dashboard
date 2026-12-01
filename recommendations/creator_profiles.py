"""Validated offline person imports; serving never downloads upstream data."""
import hashlib
from pathlib import PurePosixPath
import json
import unicodedata

from django.core.files.storage import default_storage
from django.db import transaction
from django.utils import timezone
from django.utils.html import strip_tags
from anime.journal_posters import canonical, download, storage_backend
from .creator_models import CreatorProfile
from .credits_contract import label, normalize_person
from . import credits_read


def normalize(raw, source_at):
    if not isinstance(raw, dict) or set(raw) - {'id', 'type', 'name', 'career', 'aliases', 'summary', 'image_url'}:
        raise ValueError('档案包含未知字段。请先投影为文档约定的字段。')
    person = normalize_person({k: raw[k] for k in ('id', 'name', 'type', 'career')})
    if person['person_type'] not in (1, 2):
        raise ValueError('G1 仅支持个人与制作公司档案。')
    aliases = raw.get('aliases', [])
    if not isinstance(aliases, list) or len(aliases) > 100:
        raise ValueError('别名格式无效。')
    aliases = sorted(set(label(a) for a in aliases))
    summary = raw.get('summary', '')
    if not isinstance(summary, str) or len(summary) > 20000 or any(unicodedata.category(c).startswith('C') and c not in '\r\n\t' for c in summary):
        raise ValueError('简介格式无效。')
    if source_at is None or timezone.is_naive(source_at) or source_at > timezone.now():
        raise ValueError('来源时间必须为带时区且不晚于当前的时间。')
    url = raw.get('image_url', '')
    if not isinstance(url, str) or len(url) > 1000 or url and not canonical(url):
        raise ValueError('头像仅接受已允许的 Bangumi 图片源。')
    return {'person_id': person['person_id'], 'person_type': person['person_type'], 'name': person['name'],
            'careers': person['careers'], 'aliases': aliases, 'biography': strip_tags(summary).strip(),
            'source_reference': f"https://bgm.tv/person/{person['person_id']}", 'source_at': source_at}, canonical(url)


def publish(raw, source_at, *, with_image=False):
    """Network first, then serialize by stable identity; stale imports cannot overwrite."""
    values, source_url = normalize(raw, source_at)
    digest = hashlib.sha256(json.dumps([{k:v for k,v in values.items() if k != 'source_at'}, source_url], sort_keys=True, default=str, ensure_ascii=False).encode()).hexdigest()
    image_name = ''
    image_status = 'not_requested' if source_url else 'missing'
    if with_image and source_url:
        try:
            storage = storage_backend()
            previous = CreatorProfile.objects.filter(pk=values['person_id'], image_source_url=source_url).first()
            if previous and previous.image_name and storage.exists(previous.image_name) and storage.size(previous.image_name)>0:
                image_name = previous.image_name
            else:
                result = download(source_url)
                if result is None:
                    raise ValueError('Image unavailable')
                if not 0 < result.size <= 5 * 1024 * 1024:
                    raise ValueError('Invalid image size')
                extension = PurePosixPath(result.name).suffix.lower()
                if extension not in ('.jpg', '.jpeg', '.png', '.webp', '.gif'):
                    raise ValueError('Invalid image type')
                result.seek(0)
                checksum = hashlib.sha256(result.read()).hexdigest()
                result.seek(0)
                key = f"creators/{values['person_id']}/{checksum}{extension}"
                stored = key if storage.exists(key) and storage.size(key) == result.size else storage.save(key, result)
                if not storage.exists(stored) or storage.size(stored) != result.size:
                    raise ValueError('Image upload incomplete')
                image_name = stored
            image_status = 'saved'
        except Exception:
            # No upstream proxy URL escapes into the public response. Keep the old image.
            image_status = 'failed'
    with transaction.atomic():
        row, created = CreatorProfile.objects.get_or_create(person_id=values['person_id'], defaults={**values, 'source_digest': digest})
        row = CreatorProfile.objects.select_for_update().get(pk=row.pk)
        if row.source_at > source_at:
            return {'person_id': row.pk, 'status': 'stale', 'image_status': image_status}
        if row.source_at == source_at and row.source_digest != digest:
            raise ValueError('同一来源时间对应不同内容，请核对来源版本。')
        if row.person_type != values['person_type']:
            raise ValueError('稳定身份的个人／公司类型不允许更换。')
        changed = not created and row.source_digest != digest
        for key, value in values.items():
            setattr(row, key, value)
        row.source_digest = digest
        image_changed = bool(image_name and row.image_name != image_name)
        if image_name:
            row.image_name, row.image_source_url = image_name, source_url
        if not created and (changed or image_changed):
            row.revision += 1
        row.save()
    return {'person_id': row.pk, 'status': 'created' if created else 'updated' if changed or image_changed else 'unchanged', 'image_status': image_status}


def profile(user, scope, kind, person_id):
    result = credits_read.entity_header(user, scope, kind, person_id)
    row = CreatorProfile.objects.filter(person_id=person_id, person_type=2 if kind == 'studio' else 1).first()
    if row is None:
        _, facts = credits_read.entity(scope, kind, person_id)
        person = facts.select_related('person__snapshot').order_by('-person__snapshot__source_at', 'pk').first().person
        details = {'status': 'basic', 'name': person.name,
                   'aliases': list(person.aliases.order_by('name').values_list('name', flat=True)),
                   'careers': person.careers, 'biography': '', 'image_url': None,
                   'source_reference': f'https://bgm.tv/person/{person_id}', 'source_at': person.snapshot.source_at, 'revision': 0}
    else:
        try:
            image_url = default_storage.url(row.image_name) if row.image_name else None
        except Exception:
            image_url = None
        details = {'status': 'available', **{k: getattr(row, k) for k in ('name', 'aliases', 'careers', 'biography', 'source_reference', 'source_at', 'revision')}, 'image_url': image_url}
    details['source_at'] = details['source_at'].isoformat()
    details['source_reference'] = f'https://bgm.tv/person/{person_id}'
    return {**result, 'contract_version': 'creators.profile.v1', 'profile': details}
