"""Opt-in private plan feeds. Lock order: records -> queue -> subscription.

GETs only read. A tiny event ledger is maintained by the existing transactional
plan/record writes, including restore and cascade delete. Secret URLs are never
stored: only their SHA256 is retained. They are disclosed once on create/rotate.
"""
from datetime import date, timedelta, timezone as utc
import hashlib
import json
import re
import secrets
from urllib.parse import urlsplit
from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException, NotFound, ValidationError

from .models import PlanCalendarSubscription as Subscription, PlanCalendarEvent as Event, PlanCalendarOperation as Operation, UserAnimeRecord, WatchPlan, WatchPlanQueue

VERSION = 'journal.plan-calendar.e1.v1'
PAGE_SIZE = 20
MAX_PLANS = 10000
MAX_EVENTS = 5000
SCOPES = ('active', 'high')
FEED_PREFIX = '/api/watch-plans/calendar/feed/'


class CalendarChanged(APIException):
    status_code = 409
    default_detail = '计划或订阅设置已变化，请重新读取并核对。'


class CalendarCapacity(APIException):
    status_code = 503
    default_detail = '当前计划数量超出日历单次处理范围，请缩小到“仅优先看”或整理计划后重试。'


def exact_day(value):
    if not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value or ''):
        return None
    try:
        result = date.fromisoformat(value)
        return result if result < date.max else None  # DTEND must be representable.
    except ValueError:
        return None


def title(record):
    raw = record.private_chinese_title if record.metadata_initialized else record.anime.chinese_title
    return re.sub(r'[\x00-\x1f\x7f]', ' ', raw or '').strip()[:200] or '未命名作品'


def plans(user_id):
    return WatchPlan.objects.filter(record__user_id=user_id, queue__user_id=user_id, state__in=('pending', 'ongoing')).select_related('record__anime').only(
        'record_id', 'priority', 'planned_for', 'updated_at', 'record__metadata_initialized', 'record__private_chinese_title', 'record__anime__chinese_title').order_by('planned_for', 'record_id')


def next_revision(sub):
    sub.revision += 1
    sub.save(update_fields=['revision'])
    return sub.revision


def sync_event(sub, record_id, plan=None):
    old = Event.objects.filter(subscription=sub, record_id=record_id).first()
    day = exact_day(plan.planned_for) if plan and (sub.scope == 'active' or plan.priority == 1) else None
    if day:
        summary = title(plan.record)
        if old and (old.day, old.summary, old.cancelled) == (day, summary, False):
            return
        row = old or Event(subscription=sub, record_id=record_id)
        row.day, row.summary, row.cancelled = day, summary, False
    else:
        if not old or old.cancelled:
            return
        row = old
        row.summary, row.cancelled = '已取消的观看计划', True
    row.sequence, row.changed_at = next_revision(sub), timezone.now()
    row.save()


@transaction.atomic
def sync_record(record_id, user_id):
    # No work for accounts that have never enabled subscriptions. Re-check
    # after the queue lock to serialize first creation and concurrent revokes.
    if not Subscription.objects.filter(user_id=user_id).exclude(state='revoked').exists():
        return
    queue = WatchPlanQueue.objects.select_for_update().filter(user_id=user_id).first()
    if not queue:
        return
    sub = Subscription.objects.select_for_update().filter(user_id=user_id).exclude(state='revoked').first()
    if sub:
        sync_event(sub, record_id, plans(user_id).filter(record_id=record_id).first())


def resync(sub):
    rows = list(plans(sub.user_id)[:MAX_PLANS + 1])
    if len(rows) > MAX_PLANS or sum(exact_day(p.planned_for) is not None and (sub.scope == 'active' or p.priority == 1) for p in rows) > MAX_EVENTS:
        raise CalendarCapacity()
    seen = set()
    for plan in rows:
        seen.add(plan.record_id)
        sync_event(sub, plan.record_id, plan)
    for record_id in sub.events.filter(cancelled=False).exclude(record_id__in=seen).values_list('record_id', flat=True):
        sync_event(sub, record_id)


def options(params):
    if set(params) - {'scope', 'page'} or any(len(params.getlist(k)) != 1 for k in params):
        raise ValidationError('日历预览条件不正确。')
    scope, page = params.get('scope', 'active'), params.get('page', '1')
    if scope not in SCOPES or not re.fullmatch(r'[1-9][0-9]{0,3}', page) or int(page) > 2500:
        raise ValidationError('日历预览条件不正确。')
    return scope, int(page)


def payload(user, scope='active', page=1):
    sub = Subscription.objects.filter(user=user).first()
    revision = sub.revision if sub else 0
    queue = WatchPlanQueue.objects.filter(user=user).first()
    queue_version = queue.revision if queue else 0
    rows = list(plans(user.pk)[:MAX_PLANS + 1])
    if len(rows) > MAX_PLANS:
        raise CalendarCapacity()
    selected = [p for p in rows if scope == 'active' or p.priority == 1]
    ready, missing = [], []
    counts = {k: 0 for k in ('day', 'month', 'year', 'undated', 'invalid')}
    for plan in selected:
        day = exact_day(plan.planned_for)
        value = plan.planned_for
        precision = 'day' if day else 'undated' if not value else 'invalid'
        if re.fullmatch(r'[0-9]{4}(-[0-9]{2})?', value or ''):
            try:
                date.fromisoformat(value + ('-01' if len(value) == 7 else '-01-01'))
                precision = 'month' if len(value) == 7 else 'year'
            except ValueError:
                pass
        counts[precision] += 1
        item = {'record_id': plan.record_id, 'title': title(plan.record), 'planned_for': plan.planned_for, 'priority': plan.priority}
        (ready if day else missing).append(item)
    pages = max(1, (len(ready) + PAGE_SIZE - 1) // PAGE_SIZE)
    if page > pages:
        raise ValidationError('该预览页不存在，请返回第一页。')
    if (Subscription.objects.filter(user=user).values_list('revision', flat=True).first() or 0) != revision or (WatchPlanQueue.objects.filter(user=user).values_list('revision', flat=True).first() or 0) != queue_version:
        raise CalendarChanged()
    return {'version': VERSION, 'owner_id': user.pk, 'revision': revision, 'queue_version': queue_version,
            'subscription': {'state': sub.state if sub else 'none', 'scope': sub.scope if sub else 'active', 'changed_at': sub.changed_at.isoformat() if sub else None},
            'preview_scope': scope, 'total_active': len(rows), 'selected_count': len(selected), 'precision_counts': counts,
            'count': len(ready), 'page': page, 'pages': pages, 'page_size': PAGE_SIZE, 'results': ready[(page - 1) * PAGE_SIZE:page * PAGE_SIZE],
            'missing_dates': missing[:5], 'feed_path': None, 'replayed': False,
            'policy': {'all_day': True, 'cancellation_days': 30, 'notes_included': False, 'max_events': MAX_EVENTS}}


@transaction.atomic
def command(user, raw):
    if not isinstance(raw, dict):
        raise ValidationError('请提交明确的日历订阅操作。')
    required = {'action', 'revision', 'queue_version', 'operation_id'}
    action = raw.get('action')
    extra = {'scope', 'acknowledged'} if action == 'create' else {'scope'} if action == 'scope' else {'acknowledged'} if action == 'rotate' else set()
    if set(raw) != required | extra or action not in ('create', 'scope', 'pause', 'resume', 'rotate', 'revoke') or any(type(raw.get(k)) is not int or raw[k] < 0 for k in ('revision', 'queue_version')):
        raise ValidationError('日历订阅操作字段不正确。')
    if 'scope' in extra and raw['scope'] not in SCOPES or 'acknowledged' in extra and raw['acknowledged'] is not True:
        raise ValidationError('请选择有效范围，并确认专属链接的访问范围。')
    try:
        operation_id = UUID(str(raw['operation_id']))
    except (ValueError, TypeError, AttributeError):
        raise ValidationError('操作标识无效。') from None
    # Same lock order as plan edits, deletion, history, restore and batch.
    list(UserAnimeRecord.objects.select_for_update().filter(user=user).order_by('pk').values_list('pk', flat=True))
    WatchPlanQueue.objects.get_or_create(user=user)
    queue = WatchPlanQueue.objects.select_for_update().get(user=user)
    Subscription.objects.get_or_create(user=user)
    sub = Subscription.objects.select_for_update().get(user=user)
    request_hash = hashlib.sha256(json.dumps(raw, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    prior = Operation.objects.filter(subscription=sub, operation_id=operation_id).first()
    if prior:
        if prior.request_hash != request_hash:
            raise CalendarChanged()
        result = payload(user, sub.scope); result['replayed'] = True
        return result
    if sub.revision != raw['revision'] or queue.revision != raw['queue_version']:
        raise CalendarChanged()
    allowed = {'create': ('revoked',), 'scope': ('active', 'paused'), 'pause': ('active',), 'resume': ('paused',), 'rotate': ('active', 'paused'), 'revoke': ('active', 'paused')}
    if sub.state not in allowed[action]:
        raise CalendarChanged()
    token = None
    if action in ('create', 'rotate'):
        token = secrets.token_urlsafe(32)
        sub.token_hash = hashlib.sha256(token.encode()).hexdigest()
    if action in ('create', 'scope'):
        sub.scope = raw['scope']
    if action in ('create', 'resume'):
        sub.state = 'active'
    elif action == 'pause':
        sub.state = 'paused'
    elif action == 'revoke':
        sub.state, sub.token_hash = 'revoked', None
    sub.revision += 1; sub.policy_sequence = sub.revision; sub.changed_at = timezone.now(); sub.save()
    if action == 'revoke':
        sub.events.all().delete()  # Only derived calendar events; plans remain.
    else:
        resync(sub)
    Operation.objects.create(subscription=sub, operation_id=operation_id, request_hash=request_hash)
    result = payload(user, sub.scope)
    if token:
        result['feed_path'] = FEED_PREFIX + token + '.ics'
    return result


def escape(value):
    return value.replace('\\', '\\\\').replace('\r\n', '\n').replace('\r', '\n').replace('\n', '\\n').replace(';', '\\;').replace(',', '\\,')


def fold(line):
    # RFC 5545: at most 75 octets per content line, never split a UTF-8 codepoint.
    result, part, size = [], '', 0
    for char in line:
        length = len(char.encode('utf-8'))
        if size + length > 75:
            result.append(part); part, size = ' ', 1
        part += char; size += length
    return '\r\n'.join([*result, part])


def ymd(day):
    return f'{day.year:04d}{day.month:02d}{day.day:02d}'


def render_ics(rows, *, paused=False, policy_sequence=0, changed_at=None):
    origin = settings.FRONTEND_URL.rstrip('/')
    parsed = urlsplit(origin)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment or re.search(r'[\s\x00-\x1f]', origin) or (parsed.scheme != 'https' and not settings.DEBUG):
        raise ValidationError('手账返回地址未正确配置。')
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Anime Dashboard//Private Plan Calendar E1//ZH', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:我的观看计划']
    for row in rows:
        cancelled = paused or row.cancelled
        stamp = max(row.changed_at, changed_at) if changed_at else row.changed_at
        lines += ['BEGIN:VEVENT', f'UID:{row.uid}@plan-calendar', f'SEQUENCE:{max(row.sequence, policy_sequence)}',
                  'DTSTAMP:' + stamp.astimezone(utc.utc).strftime('%Y%m%dT%H%M%SZ'),
                  'LAST-MODIFIED:' + stamp.astimezone(utc.utc).strftime('%Y%m%dT%H%M%SZ'),
                  'DTSTART;VALUE=DATE:' + ymd(row.day), 'DTEND;VALUE=DATE:' + ymd(row.day + timedelta(days=1)),
                  'SUMMARY:' + escape('已取消的观看计划' if cancelled else row.summary + ' · 个人观看计划'),
                  'STATUS:' + ('CANCELLED' if cancelled else 'CONFIRMED'), 'TRANSP:TRANSPARENT', 'CLASS:PRIVATE']
        if not cancelled:
            lines.append(f'URL:{origin}/dashboard?arrange={row.record_id}')
        lines.append('END:VEVENT')
    lines.append('END:VCALENDAR')
    return ('\r\n'.join(fold(line) for line in lines) + '\r\n').encode('utf-8')


def feed(token):
    sub = Subscription.objects.filter(token_hash=hashlib.sha256(token.encode()).hexdigest(), state__in=('active', 'paused'), user__is_active=True).first()
    if not sub:
        raise NotFound('订阅不可用。')
    cutoff = timezone.now() - timedelta(days=30)
    rows = list(sub.events.filter(Q(cancelled=False) | Q(changed_at__gte=cutoff)).order_by('day', 'uid')[:MAX_EVENTS + 1])
    if len(rows) > MAX_EVENTS:
        raise CalendarCapacity()
    content = render_ics(rows, paused=sub.state == 'paused', policy_sequence=sub.policy_sequence, changed_at=sub.changed_at)
    # A concurrent revoke, scope change or plan edit cannot release old content.
    if not Subscription.objects.filter(pk=sub.pk, revision=sub.revision, token_hash=sub.token_hash, user__is_active=True).exists():
        raise CalendarChanged()
    return content
