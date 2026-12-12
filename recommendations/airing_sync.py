"""Fenced, resumable F1 synchronization. No mail, catalog edits or private plans.

Production invocations drain bounded phases within one shared deadline. A
four-hour heartbeat resumes work; new observations are due at 08:17 / 20:17.
Raw request
checkpoints survive a function timeout, so resuming never re-fetches a successful
request. A paused review condition requires an explicit operator reset.
"""
import copy
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
import json
from pathlib import Path
import time
from uuid import uuid4
from zoneinfo import ZoneInfo

import requests
from django.db import connection, transaction
from django.utils import timezone

from .airing_models import AiringSnapshot, AiringState, AiringSyncState
from .airing_schedule import build_schedule, publish_schedule, schedule_changes, isolate_episode_revisions
from .airing_sources import SourceClient, collect, stamp, validate_bundle
from .catalog_refresh import digest
from .management.commands.publish_airing_schedule import catalog_rows
from .management.commands.refresh_catalog_archive import target_id
from .quality_readonly import readonly_snapshot
from .season_calendar import source_state
from .airing_sync_gate import latest_slot

SHANGHAI = ZoneInfo('Asia/Shanghai')
TOKYO = ZoneInfo('Asia/Tokyo')
LEASE_TIME = timedelta(minutes=7)
POLICY = 'public-airing.sync.v1'


class YieldPhase(Exception):
    pass


class LeaseLost(Exception):
    pass


class NeedsReview(ValueError):
    pass


def collection_window(now):
    monday = now.astimezone(TOKYO).replace(hour=0,minute=0,second=0,microsecond=0)
    monday -= timedelta(days=monday.weekday())
    return [(monday-timedelta(days=7)).isoformat(), (monday+timedelta(days=28)).isoformat()]


def baseline_usable(previous, window, now):
    return bool(previous and list(map(stamp,previous['window'])) == list(map(stamp,window)) and
                timedelta(0) < now-stamp(previous['observed_at']) <= timedelta(days=2))


def check_automatic_publication(previous, schedule):
    """Allow ordinary edits/cancellations; quarantine identity and large gaps."""
    report = schedule['report']
    if not report['canonical_episodes'] or not report['future_canonical_episodes']:
        raise NeedsReview('no_future_episodes')
    if report['unavailable_policy_channels']:
        raise NeedsReview('channel_policy_changed')
    changes = schedule_changes(previous, schedule)
    if changes['identity_conflicts']:
        raise NeedsReview('episode_identity_changed')
    if previous:
        start, end = map(stamp, schedule['window'])
        at = stamp(schedule['observed_at'])
        before = {
            r['key'] for r in previous['events'] if r['key'] in previous['canonical'] and
            not r['deleted'] and max(start,at) <= stamp(r['start']) < end}
        after = {r['key'] for r in schedule['events']}
        if len(before-after) > max(10, len(before)*.25):
            raise NeedsReview('large_unobserved_gap')
    return changes


class DurableClient(SourceClient):
    def __init__(self, job, store, save, deadline, **kwargs):
        super().__init__(deadline=deadline, **kwargs)
        self.job, self.store, self.save = job, store, save

    def get(self, url, params=None):
        request_id = digest([url,params])
        saved = self.job['requests'].get(request_id)
        if saved:
            raw = self.store.get(saved['artifact'])
            self.receipts.extend(saved['receipts'])
            return raw
        # Reserve enough time for the bounded upstream request and checkpoint.
        if self.deadline-self.clock() < 65:
            raise YieldPhase()
        index = len(self.receipts)
        raw = super().get(url, params)
        ref = self.store.put(f"airing-sync/v1/{self.job['id']}/{uuid4().hex}-raw-{request_id}.bin",raw)
        self.job['requests'][request_id] = {'artifact':ref,'receipts':self.receipts[index:]}
        self.save()
        return raw


def snapshot_summary(state):
    return {'policy':POLICY,'status':state.status,'phase':state.checkpoint.get('phase'),
        'last_attempt_at':state.last_attempt_at.isoformat() if state.last_attempt_at else None,
        'last_success_at':state.last_success_at.isoformat() if state.last_success_at else None,
        'observed_at':state.last_observed_at.isoformat() if state.last_observed_at else None,
        'retry_at':state.retry_at.isoformat() if state.retry_at else None,'error_code':state.error_code,
        'last_slot':state.last_slot.isoformat() if state.last_slot else None}


class Synchronizer:
    def __init__(self, store, *, expected_target, budget=180, client_factory=DurableClient, channels=None):
        if target_id() != expected_target:
            raise ValueError('Airing synchronization target mismatch')
        if not 70 <= budget <= 200:
            raise ValueError('Airing phase budget must be 70–200 seconds')
        self.store, self.budget, self.client_factory = store, budget, client_factory
        self.channels = channels
        self.token = uuid4().hex
        self.deadline = None

    def phase_deadline(self):
        deadline = min(time.monotonic()+self.budget, self.deadline or float('inf'))
        if deadline-time.monotonic() < 65:
            raise YieldPhase()
        return deadline

    def checkpoint(self):
        self.job['phase_attempts'] = 0
        updated = AiringSyncState.objects.filter(pk=1,lease=self.token,lease_until__gt=timezone.now()).update(
            checkpoint=self.job,lease_until=timezone.now()+LEASE_TIME)
        if not updated:
            raise LeaseLost()

    def claim(self, now):
        with transaction.atomic():
            AiringSyncState.objects.get_or_create(pk=1)
            state = AiringSyncState.objects.select_for_update().get(pk=1)
            if state.status == 'needs_review' or state.lease_until and state.lease_until > now:
                return None
            if state.retry_at and state.retry_at > now:
                return None
            slot = latest_slot(now)
            if not state.checkpoint:
                if state.last_slot and state.last_slot >= slot:
                    return None
                state.checkpoint = {'id':uuid4().hex,'phase':'collect','slot':slot.isoformat(),
                    'observed_at':now.isoformat(),'window':collection_window(now),'requests':{},'failures':0,
                    'previous':state.last_bundle if state.last_observed_at and
                        timedelta(0) < now-state.last_observed_at <= timedelta(days=2) else {}}
            if state.checkpoint.get('phase_attempts',0) >= 3:
                state.status, state.error_code = 'needs_review', 'repeated_phase_interruption'
                state.save()
                return None
            state.checkpoint['phase_attempts'] = state.checkpoint.get('phase_attempts',0)+1
            state.lease, state.lease_until = self.token, now+LEASE_TIME
            state.last_attempt_at, state.status, state.retry_at = now, 'running', None
            state.save()
            return copy.deepcopy(state.checkpoint)

    def artifact(self, name, value):
        # Immutable per-attempt keys avoid a timed-out invocation overwriting
        # artifacts already referenced by a newer lease holder.
        return self.store.put_json(f"airing-sync/v1/{self.job['id']}/{self.token}-{name}.json",value)

    def collect(self):
        previous = self.store.get_json(self.job['previous']) if self.job['previous'] else None
        now = stamp(self.job['observed_at'])
        previous = validate_bundle(previous) if previous else None
        if not baseline_usable(previous,self.job['window'],now):
            previous = None
        client = self.client_factory(self.job,self.store,self.checkpoint,self.phase_deadline())
        try:
            bundle = collect(*map(stamp,self.job['window']),previous=previous,observed_at=now,client=client)
        finally:
            client.session.close()
        self.job['bundle'] = self.artifact('bundle',bundle)
        self.job['phase'] = 'prepare'
        self.checkpoint()

    def prepare(self):
        deadline = self.phase_deadline()
        bundle = validate_bundle(self.store.get_json(self.job['bundle']))
        with readonly_snapshot(timeout_ms=min(120000, int((deadline-time.monotonic())*1000))):
            rows = catalog_rows(deadline=deadline)
            weekdays = source_state(timezone.now())['entries']
            current = AiringState.objects.select_related('current').filter(pk=1).first()
            revision = current.revision if current else 0
            previous = current.current.body if current and current.current else None
        local = stamp(bundle['observed_at']).astimezone(TOKYO)
        channels = self.channels if self.channels is not None else json.loads(
            (Path(__file__).parent/'data'/'airing_tv_channels.json').read_text(encoding='utf-8'))
        schedule = build_schedule(bundle,rows,channels,weekdays=weekdays,
                                  year=local.year,quarter=((local.month-1)//3)*3+1)
        schedule = isolate_episode_revisions(previous,schedule)
        changes = check_automatic_publication(previous,schedule)
        plan = {'target':target_id(),'expected_revision':revision,'schedule':schedule,'changes':changes}
        plan['fingerprint'] = digest(plan)
        self.job['plan'] = self.artifact('plan',plan)
        self.job['phase'] = 'publish'
        self.checkpoint()

    def publish(self):
        deadline = self.phase_deadline()
        plan = self.store.get_json(self.job['plan'])
        if plan['fingerprint'] != digest({k:v for k,v in plan.items() if k!='fingerprint'}) or plan['target'] != target_id():
            raise NeedsReview('plan_integrity_failed')
        with transaction.atomic():
            if connection.vendor == 'postgresql':
                with connection.cursor() as cursor:
                    timeout = min(120000, max(1000, int((deadline-time.monotonic())*1000)))
                    cursor.execute(f"SET LOCAL statement_timeout = '{timeout}ms'")
                    cursor.execute("SET LOCAL lock_timeout = '3000ms'")
            state = AiringSyncState.objects.select_for_update().get(pk=1)
            if state.lease != self.token or state.lease_until <= timezone.now():
                raise LeaseLost()
            try:
                receipt = publish_schedule(plan['schedule'],expected_revision=plan['expected_revision'],
                    catalog_rows=lambda:catalog_rows(lock=True,deadline=deadline),reconcile=False)
            except ValueError:
                # Catalog or public revision changed between prepare and apply.
                # Re-read / re-validate on another invocation, never force apply.
                self.job['replans'] = self.job.get('replans',0)+1
                if self.job['replans'] >= 3:
                    raise NeedsReview('publication_kept_changing') from None
                self.job['phase'] = 'prepare'
                self.checkpoint()
                return
            self.job.update(phase='reconcile',cursor=0,receipt=receipt,phase_attempts=0)
            state.last_bundle = self.job['bundle']
            state.last_observed_at = stamp(self.job['observed_at'])
            state.last_success_at = timezone.now()
            state.error_code = ''
            state.checkpoint = self.job
            state.save()

    def reconcile(self):
        from anime.airing_calendar import Subscription, sync_owner
        deadline = self.phase_deadline()
        owners = list(Subscription.objects.filter(state__in=('active','paused'),user__is_active=True,
            user_id__gt=self.job['cursor']).order_by('user_id').values_list('user_id',flat=True)[:25])
        for owner in owners:
            if time.monotonic()+20 > deadline:
                return
            sync_owner(owner)
            self.job['cursor'] = owner
            self.checkpoint()
        if len(owners) == 25:
            return
        self.job['phase'] = 'done'
        self.job['receipt_artifact'] = self.artifact('receipt',{
            'policy':POLICY,'completed_at':timezone.now().isoformat(),'observed_at':self.job['observed_at'],
            'result':self.job['receipt'],'plan':self.job['plan'],'bundle':self.job['bundle']})
        with transaction.atomic():
            state = AiringSyncState.objects.select_for_update().get(pk=1)
            if state.lease != self.token or state.lease_until <= timezone.now():
                raise LeaseLost()
            state.last_slot = stamp(self.job['slot'])
            state.checkpoint, state.status, state.error_code = {}, 'success', ''
            state.save()

    def tick(self, *, drain=False, invocation_budget=220):
        started = time.monotonic()
        if not 70 <= invocation_budget <= 220:
            raise ValueError('Invocation budget must leave room for R2 and cleanup')
        self.deadline = started+invocation_budget if drain else None
        self.job = self.claim(timezone.now())
        if self.job is None:
            result = snapshot_summary(AiringSyncState.objects.get(pk=1))
            return {**result,'action':'skipped','duration_seconds':round(time.monotonic()-started,3)}
        action = 'progress'
        try:
            while True:
                if self.job['phase'] in ('collect','prepare','publish') and timezone.now()-stamp(self.job['observed_at']) > timedelta(hours=20):
                    raise NeedsReview('observation_expired')
                getattr(self,self.job['phase'])()
                if not drain or self.job['phase'] == 'done':
                    break
                if time.monotonic()+65 >= self.deadline:
                    action = 'checkpointed'
                    break
        except YieldPhase:
            action = 'checkpointed'
        except LeaseLost:
            action = 'lease_lost'
        except Exception as exc:
            self.job['failures'] += 1
            review = isinstance(exc,NeedsReview) or self.job['failures'] >= 3
            code = str(exc) if isinstance(exc,NeedsReview) else type(exc).__name__
            delay = timedelta(minutes=(15,60,120)[min(self.job['failures']-1,2)])
            if isinstance(exc,requests.HTTPError) and exc.response is not None:
                value = exc.response.headers.get('Retry-After','')
                try:
                    until = timezone.now()+timedelta(seconds=int(value)) if value.isdigit() else parsedate_to_datetime(value)
                    delay = max(delay,until-timezone.now())
                except (ValueError,TypeError,OverflowError):
                    pass
            AiringSyncState.objects.filter(pk=1,lease=self.token).update(checkpoint=self.job,
                status='needs_review' if review else 'retry',error_code=code[:64],retry_at=timezone.now()+delay)
            action = 'needs_review' if review else 'retry'
        finally:
            AiringSyncState.objects.filter(pk=1,lease=self.token).update(lease='',lease_until=None)
        state = AiringSyncState.objects.get(pk=1)
        return {**snapshot_summary(state),'action':action,'duration_seconds':round(time.monotonic()-started,3)}
