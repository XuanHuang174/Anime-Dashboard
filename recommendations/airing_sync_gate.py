"""R2 wake-up hint. This module must remain usable BEFORE Django setup.

The hint avoids idle database connections; PostgreSQL leases remain authoritative.
Conditional object writes prevent an older invocation from overwriting a newer hint.
"""
from datetime import datetime, timedelta, timezone
import json
import re
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo('Asia/Shanghai')
VERSION = 'airing-wakeup.v1'


def utcnow():
    return datetime.now(timezone.utc)


def latest_slot(now):
    local = now.astimezone(SHANGHAI)
    slots = [local.replace(hour=h, minute=17, second=0, microsecond=0) for h in (8, 20)]
    return max([s for s in slots if s <= local] + [
        (local-timedelta(days=1)).replace(hour=20, minute=17, second=0, microsecond=0)])


def next_slot(slot):
    return slot.astimezone(SHANGHAI)+timedelta(hours=12)


def instant(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError('An aware wake-up timestamp is required')
    return parsed


class WakeupGate:
    def __init__(self, store, target, now=None):
        if not re.fullmatch('[a-f0-9]{64}', target or ''):
            raise ValueError('Explicit airing target fingerprint required')
        self.store, self.target = store, target
        self.now = now or utcnow()
        self.key = f'airing-sync/v1/control/{target}.json'
        self.etag = None
        self.hint = None

    def load(self):
        raw, self.etag = self.store.read_control(self.key)
        if raw is None:
            return
        try:
            hint = json.loads(raw)
            if (hint['version'] != VERSION or hint['target'] != self.target or
                    not isinstance(hint['summary'], dict) or
                    not self.now-timedelta(days=1) <= instant(hint['updated_at']) <= self.now+timedelta(minutes=5) or
                    instant(hint['next_check_at']) > self.now+timedelta(days=1)):
                return
            instant(hint['next_check_at'])
            self.hint = hint
        except (ValueError, TypeError, KeyError):
            # Repair a missing/corrupt hint through one fenced DB reconciliation.
            # The running marker is persisted first, so a killed process is recoverable.
            return

    def acquire(self, *, force=False):
        self.load()
        if not force and self.hint and self.now < instant(self.hint['next_check_at']):
            return False
        summary = dict(self.hint['summary']) if self.hint else {}
        summary.update(status='running', phase='pending')
        running = self.payload(self.now+timedelta(minutes=7), summary)
        etag = self.store.write_control(self.key, running, self.etag)
        if etag is None:
            return False
        self.etag = etag
        return True

    def payload(self, due, summary):
        return {'version':VERSION, 'target':self.target, 'updated_at':self.now.isoformat(),
                'next_check_at':due.isoformat(), 'summary':summary}

    def finish(self, result):
        now = utcnow()
        self.now = now
        if result['status'] == 'needs_review':
            due = now+timedelta(days=1)
        elif result.get('retry_at'):
            due = max(now+timedelta(minutes=1), instant(result['retry_at']))
        elif result.get('phase'):
            due = now+timedelta(minutes=7)
        elif result.get('last_slot'):
            due = next_slot(instant(result['last_slot']))
        else:
            due = latest_slot(now)
        # Only public job metadata belongs in this object, never subscriber IDs.
        fields = ('policy','status','phase','last_attempt_at','last_success_at','observed_at',
                  'retry_at','error_code','last_slot')
        summary = {key:result.get(key) for key in fields}
        return self.store.write_control(self.key, self.payload(due, summary), self.etag) is not None

    def skipped(self):
        return {**(self.hint['summary'] if self.hint else {}), 'action':'skipped',
                'database_accessed':False, 'status_source':'r2_hint'}
