"""Validated homepage composition. A draft never changes publication state."""
from copy import deepcopy

from django.conf import settings
from django.db import transaction
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from .models import Anime, HomeEditorial, UserAnimeRecord
from .showcase_policy import filter_publication_content

POSITIONS = ('center', 'top', 'bottom')


def can_manage_homepage(user):
    return bool(user and user.is_authenticated and user.is_active and user.username == settings.PUBLIC_SHOWCASE_USERNAME)


def require_owner(user):
    if not can_manage_homepage(user):
        raise PermissionDenied('仅配置站长本人可以编排首页。')


def public_records():
    return filter_publication_content(UserAnimeRecord.objects.filter(
        user__username=settings.PUBLIC_SHOWCASE_USERNAME, anime__is_active=True), 'anime__bgm_id')


def default_config():
    return {'selection': {'mode': 'auto', 'kind': 'theme', 'title': '', 'intro': '', 'items': []},
            'records': {'mode': 'auto', 'items': []}}


def config_for(preview=False):
    row = HomeEditorial.objects.filter(owner__username=settings.PUBLIC_SHOWCASE_USERNAME).first()
    return (deepcopy(row.draft if preview else row.published) or default_config(),
            row.revision if preview else row.published_revision) if row else (default_config(), 0)


def item_ids(config, active_only=False):
    return [item['record_id'] for name in ('selection', 'records')
            if not active_only or config[name]['mode'] == 'manual' for item in config[name]['items']]


def validate_config(value, complete=False):
    if not isinstance(value, dict) or set(value) != {'selection', 'records'}:
        raise ValidationError('编排必须包含站长选页和公开记录两个区块。')
    result = deepcopy(value)
    for name, fields in (('selection', {'mode', 'kind', 'title', 'intro', 'items'}), ('records', {'mode', 'items'})):
        section = result[name]
        if not isinstance(section, dict) or set(section) != fields or section['mode'] not in ('auto', 'manual'):
            raise ValidationError('编排区块格式不正确。')
        if name == 'selection':
            if section['kind'] not in ('theme', 'record'):
                raise ValidationError('选页类型不正确。')
            for key, limit in (('title', 60), ('intro', 300)):
                if not isinstance(section[key], str) or len(section[key]) > limit:
                    raise ValidationError(f'选页{key}文本超长或格式不正确。')
                section[key] = section[key].strip()
        items = section['items']
        if not isinstance(items, list) or len(items) > 3:
            raise ValidationError('每个区块最多选择 3 部作品。')
        ids = []
        for item in items:
            if not isinstance(item, dict) or set(item) != {'record_id', 'position', 'note'}:
                raise ValidationError('选片条目格式不正确。')
            if type(item['record_id']) is not int or not 1 <= item['record_id'] <= 2147483647 or item['position'] not in POSITIONS:
                raise ValidationError('作品引用或海报取景不正确。')
            if not isinstance(item['note'], str) or len(item['note']) > 300:
                raise ValidationError('首页短推荐最多 300 字。')
            item['note'] = item['note'].strip()
            ids.append(item['record_id'])
        if len(set(ids)) != len(ids):
            raise ValidationError('同一区块不能重复收录同一作品。')
        if complete and section['mode'] == 'manual':
            if not items or name == 'selection' and section['kind'] == 'record' and len(items) != 1:
                raise ValidationError('手动主题与记录区块选择 1—3 部作品，单部选页选择 1 部。')
            if name == 'selection' and section['kind'] == 'theme' and not section['title']:
                raise ValidationError('请为手动主题填写标题。')
    ids = item_ids(result, active_only=True)
    if len(set(ids)) != len(ids):
        raise ValidationError('两个手动区块存在重复作品，请调整后保存。')
    return result


class EditorialConflict(APIException):
    status_code = 409
    default_code = 'homepage_revision_changed'
    default_detail = '首页编排已在其他页面更新。你的本页编辑仍保留，请重新读取后核对。'


@transaction.atomic
def save_editorial(user, revision, draft=None, publish=False):
    require_owner(user)
    if type(revision) is not int or revision < 0:
        raise ValidationError('编排版本不正确。')
    # The existing user row also serializes the very first configuration save.
    get_user_model().objects.select_for_update().get(pk=user.pk)
    row = HomeEditorial.objects.select_for_update().filter(owner=user).first()
    if revision != (row.revision if row else 0):
        raise EditorialConflict()
    if publish:
        if row is None:
            raise ValidationError('请先保存草稿并预览。')
        config = validate_config(row.draft, complete=True)
        ids = set(item_ids(config, active_only=True))
        references = list(UserAnimeRecord.objects.filter(user=user, pk__in=ids).values('pk', 'anime_id'))
        list(Anime.objects.select_for_update().filter(pk__in=[ref['anime_id'] for ref in references]).order_by('pk').values_list('pk', flat=True))
        list(UserAnimeRecord.objects.select_for_update().filter(user=user, pk__in=ids).order_by('pk').values_list('pk', flat=True))
        if ids != set(public_records().filter(pk__in=ids).values_list('pk', flat=True)):
            raise ValidationError('选中的作品含有已撤下、不可公开或不属于站长的记录，请替换后重新预览。')
        row.published = config
        row.published_revision += 1
        row.published_at = timezone.now()
    else:
        config = validate_config(draft)
        if row is None:
            row = HomeEditorial(owner=user)
        row.draft = config
    row.revision += 1
    row.save()
    return row
