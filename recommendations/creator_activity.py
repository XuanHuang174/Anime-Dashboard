"""Published participation updates, explicit read state and opt-in in-app notices.

Public ingestion never fans out to accounts. All projections requalify current
scope and follow baselines; neither GET nor visiting a page marks an item read.
"""
from datetime import timedelta, datetime
import time
from django.core import signing
from django.db import transaction
from django.db.models import Exists, OuterRef, Max, Subquery, F, Q
from django.utils import timezone
from rest_framework import serializers
from . import credits_read as reads, creator_follows as follows
from .creator_models import (CreatorWorkPublication as Publication, CreatorActivityState as State,
    CreatorActivityRead as Read, CreatorFollow, CreatorProfile)
from .credits_api_contract import capabilities, rollout_revision, CreditsChanged
from .credits_source import digest
from .content_scope import ensure_scope, require_scope, catalog_for_scope
from anime.curations import lock_owner

CONTRACT = 'creators.activity.v1'
SALT = 'creators.activity.snapshot.v1'
LIMIT, DAYS, TTL = 1000, 90, 600
NOTICE = '关注动态有更新，可到“我的关注 → 关注动态”查看。'


def head():
    return Publication.objects.aggregate(value=Max('pk'))['value'] or 0


def publish(observations, *, baseline=False):
    """Inside Credits publication's transaction/global lock, after heads are set."""
    rows = []
    from .credits_models import CreditsAssertion
    observed = {observation.pk: observation for observation in observations if observation.coverage == 'observed'}
    studio = [pk for pk, observation in observed.items() if observation.kind == 'studio']
    voice = [pk for pk, observation in observed.items() if observation.kind == 'voice_actor']
    # All identity/snapshot qualifications stay in SQL. Return only public IDs
    # needed by the participation ledger, not repeated person/character blobs.
    facts = CreditsAssertion.objects.filter(source_eligible=True,
        person__snapshot_id=F('observation__snapshot_id'),person__person_id=F('source_person_id')).filter(
        Q(observation_id__in=studio,person__person_type=2,source_code=67) |
        Q(observation_id__in=voice,person__person_type=1,source_code=0,
          character__snapshot_id=F('observation__snapshot_id'),character__character_id=F('source_character_id'))
    ).values_list('observation_id','source_person_id')
    seen = set()
    for observation_id, person_id in facts:
        observation = observed[observation_id]
        key = (observation_id, person_id)
        if key not in seen:
            rows.append(Publication(kind=observation.kind, person_id=person_id, bangumi_id=observation.bangumi_id, observation=observation, baseline=baseline))
            seen.add(key)
    Publication.objects.bulk_create(rows, ignore_conflicts=True, batch_size=500)


def preference(user):
    state = State.objects.filter(user=user).first()
    return {'contract_version': 'creators.activity.preferences.v1', 'revision': state.revision if state else 0,
            'notifications_enabled': bool(state and state.notifications_enabled)}


def quiet(state):
    if state.notification_id:
        from anime.models import UserNotification
        UserNotification.objects.filter(pk=state.notification_id, user_id=state.user_id, is_read=False).update(is_read=True)
        state.notification = None


@transaction.atomic
def set_preference(user, raw):
    class Preference(follows.StrictSerializer):
        revision = follows.StrictInteger(min_value=0, max_value=9223372036854775807)
        notifications_enabled = follows.StrictBoolean()
    check = Preference(data=raw); check.is_valid(raise_exception=True)
    lock_owner(user)
    state, _ = State.objects.get_or_create(user=user)
    if state.revision != check.validated_data['revision']:
        raise CreditsChanged()
    enabled = check.validated_data['notifications_enabled']
    if state.notifications_enabled != enabled:
        quiet(state)
        state.notifications_enabled = enabled
        state.notification_after = head()
        state.revision += 1
        state.save()
    return preference(user)


def reset_follow_baselines(user, preferences=None):
    """Called with the owner lock when explicitly restoring this follow section."""
    cutoff = head()
    CreatorFollow.objects.filter(user=user).update(activity_after=cutoff)
    state, _ = State.objects.get_or_create(user=user)
    quiet(state)
    state.notification_after = cutoff
    if preferences is not None:
        state.notifications_enabled = preferences['notifications_enabled']
    state.revision += 1
    state.save()


def revision(user, scope):
    # No public labels/private values in the token. Hidden/ambiguous records also
    # affect eligibility, so bind their existing private Credits revision.
    private, _, _ = reads.live_revision(user, scope, 'creator-activity')
    profile_ids = CreatorFollow.objects.filter(user=user).values('person_id')
    return digest([private, follows.version(user), preference(user), rollout_revision(user),
        list(CreatorProfile.objects.filter(pk__in=Subquery(profile_ids)).order_by('pk').values_list('pk', 'revision'))])


def eligible(user, scope, cutoff, start):
    _, _, excluded = reads.live_revision(user, scope, 'creator-activity')
    owned = CreatorFollow.objects.filter(user=user, kind=OuterRef('kind'), person_id=OuterRef('person_id'), activity_after__lt=OuterRef('pk'))
    query = Publication.objects.filter(baseline=False, pk__lte=cutoff, published_at__gte=start).exclude(bangumi_id__in=excluded).annotate(_followed=Exists(owned)).filter(_followed=True)
    flags = capabilities(user)
    # UNION is unnecessary: a correlated EXISTS checks the exact person/work pair.
    from django.db.models import Q
    allowed = Q(pk__in=[])
    for kind in ('voice_actor', 'studio'):
        if not flags[kind]:
            continue
        facts = reads.valid_facts(scope, kind).filter(source_person_id=OuterRef('person_id'), observation__bangumi_id=OuterRef('bangumi_id'))
        field = '_valid_' + kind
        query = query.annotate(**{field: Exists(facts)})
        allowed |= Q(kind=kind, **{field: True})
    return query.filter(allowed).annotate(_read=Exists(Read.objects.filter(user=user, publication_id=OuterRef('pk')))).order_by('-pk')


def load_snapshot(token, user, scope, kind, status):
    try:
        body = signing.loads(token, salt=SALT, max_age=TTL)
    except (signing.BadSignature, TypeError, ValueError):
        raise CreditsChanged() from None
    if (not isinstance(body, dict) or set(body) != {'owner', 'scope', 'revision', 'cutoff', 'start', 'kind', 'status', 'selection', 'expires'}
            or body['owner'] != user.pk or body['scope'] != scope or body['kind'] != kind or body['status'] != status
            or type(body['cutoff']) is not int or body['cutoff'] < 0 or not isinstance(body['start'], str)
            or type(body['expires']) is not int or not int(time.time()) < body['expires'] <= int(time.time()) + TTL):
        raise CreditsChanged()
    try:
        start = datetime.fromisoformat(body['start'])
        if timezone.is_naive(start): raise ValueError()
    except (TypeError, ValueError):
        raise CreditsChanged() from None
    if body['revision'] != revision(user, scope):
        raise CreditsChanged()
    rows, _ = selected(user, scope, body['cutoff'], start, kind, status)
    if body['selection'] != digest([(r.pk, r._read) for r in rows]):
        raise CreditsChanged()
    return body, start


def selected(user, scope, cutoff, start, kind, status):
    query = eligible(user, scope, cutoff, start)
    if kind != 'all': query = query.filter(kind=kind)
    if status == 'unread': query = query.filter(_read=False)
    rows = list(query[:LIMIT + 1])
    return rows[:LIMIT], len(rows) > LIMIT


def feed(user, scope, query):
    kind, status = query['kind'], query['status']
    if query.get('snapshot'):
        body, start = load_snapshot(query['snapshot'], user, scope, kind, status)
    else:
        start = timezone.now() - timedelta(days=DAYS)
        body = {'owner': user.pk, 'scope': scope, 'revision': revision(user, scope), 'cutoff': head(),
                'start': start.isoformat(), 'kind': kind, 'status': status, 'expires': int(time.time()) + TTL}
    rows, truncated = selected(user, scope, body['cutoff'], start, kind, status)
    body['selection'] = digest([(r.pk, r._read) for r in rows])
    ids = [r.bangumi_id for r in rows]
    catalog = {r.bangumi_id: r for r in catalog_for_scope(scope).filter(bangumi_id__in=ids).only('bangumi_id', 'title_zh', 'title_jp', 'season')}
    people, public = {}, {r.pk: r for r in CreatorProfile.objects.filter(pk__in=[r.person_id for r in rows]).only('person_id', 'person_type', 'name')}
    results = []
    for row in rows[(query['page'] - 1) * 20:query['page'] * 20]:
        key = row.kind, row.person_id
        if key not in people:
            people[key] = reads.entity(scope, *key)[0]['name']
        person = public.get(row.person_id)
        name = person.name if person and person.person_type == (2 if row.kind == 'studio' else 1) else people[key]
        work = catalog[row.bangumi_id]
        results.append({'id': row.pk, 'kind': row.kind, 'person_id': row.person_id, 'person_name': name,
            'bangumi_id': row.bangumi_id, 'title': work.title_zh or work.title_jp, 'release_period': work.season,
            'published_at': row.published_at.isoformat(), 'is_read': row._read})
    return {'contract_version': CONTRACT, 'page': query['page'], 'page_size': 20, 'count': len(rows),
            'unread_count': sum(not r._read for r in rows), 'truncated': truncated, 'window_days': DAYS, 'limit': LIMIT,
            'conditions': {'kind': kind, 'status': status}, 'snapshot': signing.dumps(body, salt=SALT, compress=True),
            'expires_at': body['expires'], 'server_time': int(time.time()),
            'preferences': preference(user), 'results': results}


@transaction.atomic
def mark(user, scope, raw):
    class Mark(follows.StrictSerializer):
        action = serializers.ChoiceField(choices=('read', 'unread', 'read_all'))
        snapshot = serializers.CharField(max_length=4096)
        kind = serializers.ChoiceField(choices=('all', 'studio', 'voice_actor'), default='all')
        status = serializers.ChoiceField(choices=('all', 'unread'), default='all')
        publication_id = follows.StrictInteger(min_value=1, max_value=9223372036854775807, required=False)
    check = Mark(data=raw); check.is_valid(raise_exception=True); data = check.validated_data
    if (data['action'] == 'read_all') == ('publication_id' in data):
        raise serializers.ValidationError('请选择单条动态或本次筛选全部动态。')
    lock_owner(user); ensure_scope(user, scope)
    body, start = load_snapshot(data['snapshot'], user, scope, data['kind'], data['status'])
    rows, _ = selected(user, scope, body['cutoff'], start, data['kind'], data['status'])
    ids = {r.pk for r in rows}
    if data['action'] != 'read_all':
        if data['publication_id'] not in ids:
            raise CreditsChanged()
        ids = {data['publication_id']}
    if data['action'] == 'unread':
        Read.objects.filter(user=user, publication_id__in=ids).delete()
    else:
        Read.objects.bulk_create([Read(user=user, publication_id=i) for i in ids], ignore_conflicts=True, batch_size=500)
    # Public publication may append during this transaction. Its cutoff ensures
    # new items remain unread; changed private/scope qualification is rejected.
    if body['revision'] != revision(user, scope):
        raise CreditsChanged()
    if set(eligible(user, scope, body['cutoff'], start).filter(pk__in=ids).values_list('pk', flat=True)) != ids:
        raise CreditsChanged()
    ensure_scope(user, scope)
    state, _ = State.objects.get_or_create(user=user)
    state.revision += 1
    quiet(state)
    state.save()
    return {'contract_version': 'creators.activity.mark.v1', 'processed': len(ids), 'revision': state.revision}


@transaction.atomic
def deliver(user):
    """Coalesce safe-scope notices. Called from existing in-app poll or command."""
    lock_owner(user)
    state = State.objects.filter(user=user).first()
    if not state or not state.notifications_enabled:
        return False
    scope, cutoff = require_scope(user, 'safe'), head()
    expected = revision(user, scope)
    unread = eligible(user, scope, cutoff, timezone.now() - timedelta(days=DAYS)).filter(_read=False)
    if not unread.exists():
        quiet(state)
    elif unread.filter(pk__gt=state.notification_after).exists():
        from anime.models import UserNotification
        pending = UserNotification.objects.filter(pk=state.notification_id, user=user, is_read=False).exists() if state.notification_id else False
        if not pending:
            state.notification = UserNotification.objects.create(user=user, message=NOTICE)
    if expected != revision(user, scope): raise CreditsChanged()
    ensure_scope(user, scope)
    changed = bool(state.notification_id and state.notification_after < cutoff)
    state.notification_after = cutoff
    state.save()
    return changed
