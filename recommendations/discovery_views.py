"""Anonymous, bounded public directory; no recommendation engine or own records."""
import hashlib
import json
import math
import re

from django.core import signing
from django.db import DatabaseError
from django.db.models import Case, IntegerField, Q, Value, When
from django.db.models.functions import Substr
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import permissions
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from .adult_policy import PROHIBITED_IDENTITIES
from .discovery_fields import TYPES
from .identity import public_cover_url
from .models import RecommendationAnime
from .taxonomy import AVAILABLE_TAGS

VERSION = 'public-discovery.v1'
SALT = 'public-discovery-cursor.v1'
PAGE_SIZE = 24
LIST_FIELDS = ('bangumi_id', 'title_zh', 'title_jp', 'score', 'cover_url', 'season', 'status_type',
               'nsfw', 'discovery_year', 'discovery_month', 'discovery_type', 'discovery_topics')


def public_catalog():
    # Same default catalog boundary as existing exploration. Public browsing
    # never inherits a viewer's private expanded-content qualification.
    return RecommendationAnime.objects.filter(nsfw=False, bangumi_id__gt=0).exclude(bangumi_id__in=PROHIBITED_IDENTITIES)


def summarize(anime):
    return {'bangumi_id': anime.bangumi_id, 'title': anime.title_zh or anime.title_jp or f'未命名动画 {anime.bangumi_id}',
            'original': anime.title_jp, 'season': anime.season, 'year': anime.discovery_year or None,
            'month': anime.discovery_month or None, 'type': anime.discovery_type,
            'score': anime.score if anime.score and math.isfinite(anime.score) else None,
            'tags': anime.discovery_topics.strip('|').split('|') if anime.discovery_topics else [],
            'cover': public_cover_url(anime), 'href': f'/discover/{anime.bangumi_id}'}


def current(rows, detail=False):
    fields = LIST_FIELDS + (('public_synopsis',) if detail else ())
    query = public_catalog().filter(bangumi_id__in=[a.bangumi_id for a in rows])
    if detail:
        query = query.annotate(public_synopsis=Substr('synopsis', 1, 20001))
    actual = {row['bangumi_id']: row for row in query.values(*fields)}
    return all(actual.get(a.bangumi_id) == {f: getattr(a, f) for f in fields} for a in rows)


def query_options(params):
    if set(params) - {'q', 'tag', 'year', 'quarter', 'type', 'sort', 'cursor'} or any(len(params.getlist(key)) != 1 for key in params):
        raise ValidationError('发现目录只支持关键词、题材、年份、季度、类型、排序和翻页。')
    opts = {key: params.get(key, '').strip() for key in ('q', 'tag', 'year', 'quarter', 'type')}
    opts['sort'] = params.get('sort', 'newest')
    if len(opts['q']) > 120 or any(ord(c) < 32 for c in opts['q']):
        raise ValidationError('搜索词最多 120 字，不能含控制字符。')
    if opts['q'].isdigit() and (not re.fullmatch('[1-9][0-9]{0,9}', opts['q']) or int(opts['q']) > 2147483647):
        raise ValidationError('Bangumi ID 不正确。')
    if opts['tag'] and opts['tag'] not in AVAILABLE_TAGS or opts['type'] and opts['type'] not in TYPES:
        raise ValidationError('题材或作品类型不正确。')
    if opts['year'] and not re.fullmatch('[1-9][0-9]{3}', opts['year']) or opts['quarter'] not in ('', '1', '2', '3', '4'):
        raise ValidationError('年份或季度不正确。')
    if opts['sort'] not in ('newest', 'oldest', 'score'):
        raise ValidationError('排序不正确。')
    return opts


@method_decorator(never_cache, name='dispatch')
class DiscoveryView(APIView):
    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)
    http_method_names = ['get', 'head', 'options']

    def handle_exception(self, exc):
        if isinstance(exc, DatabaseError):
            return Response({'detail': '动画目录暂时无法读取，请稍后重试。'}, status=503)
        return super().handle_exception(exc)

    def get(self, request, bangumi_id=None):
        if bangumi_id is not None:
            return self.detail(request, bangumi_id)
        opts = query_options(request.query_params)
        query = public_catalog()
        if opts['q']:
            query = query.filter(bangumi_id=int(opts['q'])) if opts['q'].isdigit() else query.filter(
                Q(title_zh__icontains=opts['q']) | Q(title_jp__icontains=opts['q']))
        if opts['tag']:
            query = query.filter(discovery_topics__contains='|' + opts['tag'] + '|')
        if opts['year']:
            query = query.filter(discovery_year=int(opts['year']))
        if opts['quarter']:
            start = (int(opts['quarter']) - 1) * 3 + 1
            query = query.filter(discovery_month__gte=start, discovery_month__lt=start+3)
        if opts['type']:
            query = query.filter(discovery_type=opts['type'])
        order = [('discovery_year', -1), ('discovery_month', -1), ('bangumi_id', 1)]
        if opts['sort'] == 'oldest':
            query = query.exclude(discovery_year=0)
            order = [('discovery_year', 1), ('discovery_month', 1), ('bangumi_id', 1)]
        elif opts['sort'] == 'score':
            order = [('score', -1), ('bangumi_id', 1)]
        if opts['q'] and not opts['q'].isdigit():
            query = query.annotate(search_rank=Case(
                When(Q(title_zh__iexact=opts['q']) | Q(title_jp__iexact=opts['q']), then=Value(0)),
                When(Q(title_zh__istartswith=opts['q']) | Q(title_jp__istartswith=opts['q']), then=Value(1)),
                default=Value(2), output_field=IntegerField()))
            order = [('search_rank', 1)] + order
        signature = hashlib.sha256(json.dumps(opts, sort_keys=True).encode()).hexdigest()
        token = request.query_params.get('cursor', '')
        before = False
        if token:
            try:
                if len(token) > 1024:
                    raise ValueError()
                cursor = signing.loads(token, salt=SALT, max_age=3600)
                if set(cursor) != {'query', 'keys', 'before'} or cursor['query'] != signature or type(cursor['before']) is not bool:
                    raise ValueError()
                keys, before = cursor['keys'], cursor['before']
                if not isinstance(keys, list) or len(keys) != len(order) or any(type(k) not in (int, float) or not math.isfinite(k) for k in keys):
                    raise ValueError()
            except (signing.BadSignature, ValueError, TypeError, KeyError):
                raise ValidationError({'detail': '翻页链接已失效或与筛选不符，请从第一页重新浏览。', 'code': 'discovery_cursor_invalid'}) from None
            condition = Q()
            for i, (field, direction) in enumerate(order):
                lookup = 'gt' if (direction == 1) != before else 'lt'
                condition |= Q(**{order[j][0]: keys[j] for j in range(i)}, **{field+'__'+lookup: keys[i]})
            query = query.filter(condition)
        ordered = [('-' if direction * (-1 if before else 1) < 0 else '') + field for field, direction in order]
        rows = list(query.only(*LIST_FIELDS).order_by(*ordered)[:PAGE_SIZE + 1])
        more = len(rows) > PAGE_SIZE
        rows = rows[:PAGE_SIZE]
        if before:
            rows.reverse()
        results = [summarize(row) for row in rows]
        if not current(rows):
            return Response({'detail': '公开目录资料已变化，请重新读取。'}, status=409)
        def link(row, backwards):
            return signing.dumps({'query': signature, 'keys': [getattr(row, key) for key, _ in order], 'before': backwards}, salt=SALT, compress=True)
        return Response({'version': VERSION, 'results': results, 'page_size': PAGE_SIZE,
                         'filters': {'tags': AVAILABLE_TAGS, 'types': TYPES},
                         'next': link(rows[-1], False) if rows and (bool(token) if before else more) else None,
                         'previous': link(rows[0], True) if rows and (more if before else bool(token)) else None})

    def detail(self, request, bangumi_id):
        if request.query_params:
            raise ValidationError('作品详情不接受额外筛选参数。')
        anime = public_catalog().annotate(public_synopsis=Substr('synopsis', 1, 20001)).only(*LIST_FIELDS).filter(bangumi_id=bangumi_id).first()
        if not anime:
            raise NotFound('这部作品暂未进入公开目录，或资料已不可用。')
        data = summarize(anime)
        data.update(synopsis=anime.public_synopsis[:20000], synopsis_truncated=len(anime.public_synopsis) > 20000,
                    source_url=f'https://bgm.tv/subject/{anime.bangumi_id}')
        if not current([anime], detail=True):
            return Response({'detail': '公开目录资料已变化，请重新读取。'}, status=409)
        return Response({'version': VERSION, 'item': data})
