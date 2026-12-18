"""Explicit three-work sampling. GET is read-only; no preference learning."""
import hashlib
import json
import re
import secrets

from django.core import signing
from django.db import DatabaseError
from django.utils import timezone
from rest_framework import permissions
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.views import APIView

from anime.models import UserAnimeRecord
from .discovery_views import public_catalog, summarize, LIST_FIELDS
from .quality_readonly import readonly_snapshot
from .resolution import resolved_records
from .taxonomy import AVAILABLE_TAGS, canonical_tag

VERSION = 'quick-pick.e2.v1'
SALT = 'quick-pick.e2.cursor'
SLOT_VERSION = 'quick-pick.g8.v2'
SLOT_SALT = 'quick-pick.g8.slots'
TYPES = ('TV', 'WEB', 'OVA', '剧场版')
MAX_PUBLIC = 50000
MAX_PRIVATE = 10000


class PickChanged(APIException):
    status_code = 409
    default_detail = '候选范围或登录账号已变化，请按当前条件重新选片。'


class PickUnavailable(APIException):
    status_code = 503
    default_detail = '选片范围暂时无法完整读取，请稍后重试。'


def options(params, *, slots=False):
    allowed = {'tag', 'type', 'cursor'}
    if slots:
        allowed.update(('keep', 'progress'))
    if set(params) - allowed or any(len(params.getlist(k)) != 1 for k in params):
        raise ValidationError('选片只接受题材、形式和本次换组标识。')
    opts = {k: params.get(k, '') for k in ('tag', 'type')}
    if opts['tag'] not in ('', *AVAILABLE_TAGS) or opts['type'] not in ('', *TYPES):
        raise ValidationError('请选择有效题材和作品形式。')
    token = params.get('cursor', '')
    if len(token) > 1500:
        raise ValidationError('换组标识无效，请重新选片。')
    return opts, token


def public_rows(opts):
    query = public_catalog().filter(recommendation_eligible=True, discovery_excluded=False,
        discovery_type__in=TYPES, discovery_regions__contains='|日本|', rating_count__gte=100,
        discovery_release_end__lte=timezone.localdate())
    if opts['tag']:
        query = query.filter(discovery_topics__contains='|' + opts['tag'] + '|')
    if opts['type']:
        query = query.filter(discovery_type=opts['type'])
    rows = list(query.order_by('bangumi_id').values_list('bangumi_id', flat=True)[:MAX_PUBLIC + 1])
    if len(rows) > MAX_PUBLIC:
        raise PickUnavailable()
    return [{'key': f'public:{identity}', 'bangumi_id': identity} for identity in rows]


def private_rows(user, opts):
    # Include local-only wishlist entries, without inventing a public identity or
    # TV format from a title. Source format is usable only after safe resolution.
    resolved = resolved_records(user, include_profile=False, max_rows=MAX_PRIVATE)
    if not resolved.schema_available:
        raise PickUnavailable()
    identities = {r['pk']: r['resolved_bangumi_id'] for r in resolved}
    types = dict(public_catalog().filter(bangumi_id__in=set(identities.values())).values_list('bangumi_id', 'discovery_type'))
    fields = ['pk', 'metadata_initialized', 'custom_tags']
    names = ('chinese_title', 'japanese_title', 'airing_period', 'base_tags', 'poster_url', 'poster_image')
    for name in names:
        fields += ['private_' + name, 'anime__' + name]
    rows = list(UserAnimeRecord.objects.filter(user=user, watch_status='plan').order_by('pk').values(*fields)[:MAX_PRIVATE + 1])
    if len(rows) > MAX_PRIVATE:
        raise PickUnavailable()
    result = []
    for row in rows:
        prefix = 'private_' if row['metadata_initialized'] else 'anime__'
        tags = sorted({tag for raw in [*(row[prefix+'base_tags'] or []), *(row['custom_tags'] or [])] if (tag := canonical_tag(raw))})
        kind = types.get(identities.get(row['pk']), '')
        if opts['tag'] and opts['tag'] not in tags or opts['type'] and opts['type'] != kind:
            continue
        period = row[prefix+'airing_period'] or ''
        # Store only a storage name here; signed media URLs are generated for
        # the three selected cards below, not for the entire private wishlist.
        result.append({'key': f"mine:{row['pk']}", 'record_id': row['pk'], 'bangumi_id': None,
            'title': row[prefix+'chinese_title'] or row[prefix+'japanese_title'] or '未命名作品',
            'original': row[prefix+'japanese_title'], 'season': period, 'year': None, 'month': None,
            'type': kind, 'tags': tags, 'cover': row[prefix+'poster_url'] or '', '_image': row[prefix+'poster_image'],
            'href': f"/dashboard?record={row['pk']}", 'score': None, 'rating_count': None, 'collection_count': None})
    return result


def choose(request, private=False):
    opts, token = options(request.query_params)
    owner = request.user.pk if private else None
    rows = private_rows(request.user, opts) if private else public_rows(opts)
    digest = hashlib.sha256(json.dumps([VERSION, owner, opts, timezone.localdate().isoformat(), [r['key'] for r in rows]], sort_keys=True).encode()).hexdigest()
    seed, offset = secrets.token_hex(16), 0
    if token:
        try:
            saved = signing.loads(token, salt=SALT, max_age=1800)
            if (set(saved) != {'digest', 'seed', 'offset'} or saved['digest'] != digest
                or not isinstance(saved['seed'], str) or not re.fullmatch('[a-f0-9]{32}', saved['seed'])
                or type(saved['offset']) is not int or saved['offset'] < 0 or saved['offset'] % 3
                or saved['offset'] >= max(1, len(rows))):
                raise ValueError()
            seed, offset = saved['seed'], saved['offset']
        except (signing.BadSignature, ValueError, TypeError, KeyError):
            raise PickChanged() from None
    ordered = sorted(rows, key=lambda row: hashlib.sha256((seed + ':' + row['key']).encode()).digest())
    selected = ordered[offset:offset+3]
    selected = cards(request, selected, private)
    def cursor(start):
        return signing.dumps({'digest': digest, 'seed': seed, 'offset': start}, salt=SALT, compress=True)
    return {'version': VERSION, 'owner_id': owner, 'source': 'mine' if private else 'public', 'conditions': opts,
        'count': len(rows), 'seen': offset + len(selected), 'results': selected, 'cursor': cursor(offset),
        'next': cursor(offset+3) if offset+3 < len(rows) else None,
        'filters': {'tags': AVAILABLE_TAGS, 'types': TYPES},
        'policy': {'writes': False, 'personalized': False, 'page_size': 3, 'expires_minutes': 30}}


def cards(request, selected, private):
    if private:
        from anime.models import UserAnimeRecord as Record
        storage = Record._meta.get_field('private_poster_image').storage
        for row in selected:
            if image := row.pop('_image'):
                row['cover'] = request.build_absolute_uri(storage.url(image))
    else:
        catalog = {a.bangumi_id: a for a in public_catalog().filter(bangumi_id__in=[r['bangumi_id'] for r in selected]).only(*LIST_FIELDS)}
        selected = [{'key': row['key'], 'record_id': None, **summarize(catalog[row['bangumi_id']])} for row in selected]
    return selected


def read_slots(token, digest, count):
    try:
        state = signing.loads(token, salt=SLOT_SALT, max_age=1800)
        positions = state['positions']
        seen = state['seen']
        occupied = [p for p in positions if p is not None]
        if (state['digest'] != digest or not re.fullmatch('[a-f0-9]{32}', state['seed'])
                or type(seen) is not int or not 0 <= seen <= count
                or type(state['group']) is not int or not 1 <= state['group'] <= max(1, seen)
                or not isinstance(positions, list) or len(positions) != 3
                or len(occupied) != len(set(occupied)) or bool(occupied) != bool(count)
                or any(type(p) is not int or not 0 <= p < seen for p in occupied)):
            raise ValueError()
        return state
    except (signing.BadSignature, ValueError, TypeError, KeyError):
        raise PickChanged() from None


def advance(state, count, keep, progress):
    # Slots are one-based on the wire. Positions index the stable shuffled sequence.
    seen = progress['seen']
    positions = []
    for slot, position in enumerate(state['positions'], 1):
        if slot in keep:
            if position is None:
                raise ValidationError('只能保留已有作品的位置。')
        elif seen < count:
            position = seen
            seen += 1
        else:
            position = None
        positions.append(position)
    if seen == progress['seen']:
        raise ValidationError('没有可替换的位置或新作品。')
    return dict(state, positions=positions, seen=seen, group=progress['group']+1)


def choose_slots(request, private):
    params = request.query_params
    opts, token = options(params, slots=True)
    moving = 'keep' in params
    if (moving and (not token or not re.fullmatch('1?2?3?', params['keep']))
            or 'progress' in params and (not moving or not 0 < len(params['progress']) <= 1500)):
        raise ValidationError('请提供有效的组别与保留位置。')
    owner = request.user.pk if private else None
    rows = private_rows(request.user, opts) if private else public_rows(opts)
    count = len(rows)
    digest = hashlib.sha256(json.dumps([SLOT_VERSION, owner, opts, timezone.localdate().isoformat(),
        [r['key'] for r in rows]], sort_keys=True).encode()).hexdigest()
    if token:
        state = read_slots(token, digest, count)
        if moving:
            progress = read_slots(params['progress'], digest, count) if 'progress' in params else state
            if (progress['seed'] != state['seed'] or progress['seen'] < state['seen']
                    or progress['group'] < state['group']):
                raise PickChanged()
            state = advance(state, count, set(map(int, params['keep'])), progress)
    else:
        state = dict(digest=digest, seed=secrets.token_hex(16), group=1, seen=min(count, 3),
                     positions=[i if i < count else None for i in range(3)])
    ordered = sorted(rows, key=lambda row: hashlib.sha256((state['seed'] + ':' + row['key']).encode()).digest())
    slots = [i for i, p in enumerate(state['positions'], 1) if p is not None]
    selected = [ordered[p] for p in state['positions'] if p is not None]
    remaining = count - state['seen']
    def sign(value):
        return signing.dumps(value, salt=SLOT_SALT, compress=True)
    return {'version': SLOT_VERSION, 'owner_id': owner, 'source': 'mine' if private else 'public', 'conditions': opts,
        'count': count, 'seen': state['seen'], 'remaining': remaining, 'group': state['group'], 'slots': slots,
        'results': cards(request, selected, private), 'cursor': sign(state),
        'next': sign(advance(state, count, set(), state)) if remaining else None,
        'filters': {'tags': AVAILABLE_TAGS, 'types': TYPES},
        'policy': {'writes': False, 'personalized': False, 'page_size': 3, 'expires_minutes': 30}}


class QuickPickView(APIView):
    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)
    http_method_names = ['get', 'head', 'options']
    private = False
    sampler = staticmethod(choose)

    def get(self, request):
        with readonly_snapshot():
            return Response(self.sampler(request, self.private))

    def handle_exception(self, exc):
        if isinstance(exc, DatabaseError):
            return Response({'detail': PickUnavailable.default_detail}, status=503)
        return super().handle_exception(exc)

    def finalize_response(self, request, response, *args, **kwargs):
        response['Cache-Control'] = 'private, no-store, max-age=0'
        response['Vary'] = 'Authorization, Cookie'
        response['Referrer-Policy'] = 'no-referrer'
        return super().finalize_response(request, response, *args, **kwargs)


class PrivateQuickPickView(QuickPickView):
    authentication_classes = api_settings.DEFAULT_AUTHENTICATION_CLASSES
    permission_classes = (permissions.IsAuthenticated,)
    private = True


class QuickPickOptionsView(QuickPickView):
    def get(self, request):
        if request.query_params:
            raise ValidationError('选片条件词表不接受附加参数。')
        return Response({'version': VERSION, 'contracts': [VERSION, SLOT_VERSION],
                         'filters': {'tags': AVAILABLE_TAGS, 'types': TYPES}})
