"""Bounded source adapters. No database, HTML scraping, recurrence expansion or mail."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import time
from urllib.parse import urlsplit, urljoin
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

import requests

from .artifact_digest import digest

JST = ZoneInfo('Asia/Tokyo')
UTC = timezone.utc
SYObOI = 'https://cal.syoboi.jp/db.php'
BANGUMI_DATA = 'https://unpkg.com/bangumi-data@0.3/dist/data.json'
VERSION = 'airing-source.f1.v1'
MAX_BYTES = 24 * 1024 * 1024
MAX_PROGRAMMES = 30000
PROGRAM_FIELDS = 'PID,TID,ChID,Count,StTime,EdTime,StOffset,Flag,Deleted,Warn,Revision,LastUpdate'
TITLE_FIELDS = 'TID,Title,FirstYear,FirstMonth,Cat,LastUpdate'


def stamp(value):
    """ISO timestamps must carry an offset. Never inherit the machine timezone."""
    if not isinstance(value, str) or len(value) > 60:
        raise ValueError('Invalid timestamp')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('Timestamp must include timezone')
    return result.astimezone(UTC)


def source_time(value):
    # Syoboi db.php wall-clock values are Japanese local time. Support extended
    # broadcast-hour notation without reusing its weekday as a civil date.
    match = re.fullmatch(r'(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})', value or '')
    if not match or not 0 <= int(match[2]) <= 47 or int(match[3]) > 59 or int(match[4]) > 59:
        raise ValueError('Invalid Japanese source time')
    return (datetime.fromisoformat(match[1]).replace(tzinfo=JST)
            + timedelta(hours=int(match[2]), minutes=int(match[3]), seconds=int(match[4]))).astimezone(UTC)


def integer(value, low=0, high=2147483647):
    if not isinstance(value, str) or not re.fullmatch(r'\d{1,10}', value) or not low <= int(value) <= high:
        raise ValueError('Invalid source integer')
    return int(value)


def xml_rows(raw, kind, *, empty_is_valid=False):
    if not isinstance(raw, bytes) or len(raw) > MAX_BYTES or re.search(br'<!\s*(DOCTYPE|ENTITY)', raw, re.I):
        raise ValueError('Unsafe or oversized source XML')
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        raise ValueError('Invalid source XML') from None
    if root.tag == kind+'LookupResponse' and empty_is_valid and root.findtext('Result/Code')=='404' and root.find(f'{kind}Items') is None:
        return []
    if root.tag != kind + 'LookupResponse' or root.findtext('Result/Code') != '200':
        raise ValueError('Upstream application result was not successful')
    nodes = root.findall(f'{kind}Items/{kind}Item')
    if len(nodes) >= (5000 if kind == 'Prog' else 10000):
        raise ValueError('Source response may be truncated; narrow the requested range')
    rows = [{child.tag: child.text or '' for child in node} for node in nodes]
    key = {'Prog':'PID', 'Title':'TID', 'Ch':'ChID'}[kind]
    identities = [integer(row.get(key), 1) for row in rows]
    if len(set(identities)) != len(identities):
        raise ValueError('Duplicate source identity')
    return rows


def programmes(rows):
    valid, pending, blocked = {}, [], set()
    for row in rows:
        pid = integer(row.get('PID'), 1)
        if pid in blocked:
            continue
        try:
            tid, channel = integer(row.get('TID'), 1), integer(row.get('ChID'), 1)
            revision = integer(row.get('Revision'))
            deleted = integer(row.get('Deleted'), high=1)
            flags = integer(row.get('Flag'), high=255)
            start, end = source_time(row.get('StTime')), source_time(row.get('EdTime'))
            # Keep unknown offsets/flags out rather than guessing their meaning.
            offset = row.get('StOffset', '0')
            if not re.fullmatch(r'-?\d{1,6}', offset) or flags & ~15 or not start < end <= start + timedelta(hours=24):
                raise ValueError('Unsupported episode timing or flags')
            count = row.get('Count', '')
            episode = integer(count, 1, 10000) if count else None
            last = source_time(row.get('LastUpdate'))
            event = {'pid':pid, 'tid':tid, 'channel':channel, 'episode':episode,
                     'start':start.isoformat(), 'end':end.isoformat(), 'revision':revision,
                     'deleted':bool(deleted), 'rerun':bool(flags & 8),
                     'flags':flags, 'offset':int(offset), 'warning':row.get('Warn', '')[:200],
                     'last_update':last.isoformat()}
            if pid in valid and valid[pid] != event:
                raise ValueError('Conflicting PID')
            valid[pid] = event
        except ValueError as exc:
            valid.pop(pid, None); blocked.add(pid)
            pending.append({'pid':pid, 'reason':str(exc)})
    return valid, pending


class SourceClient:
    """One collector per destination; wait AFTER responses, bounded retries."""
    def __init__(self, session=None, sleep=time.sleep, clock=time.monotonic, raw_sink=None, deadline=None):
        self.session = session or requests.Session()
        self.sleep, self.clock, self.last = sleep, clock, None
        self.receipts = []
        self.raw_sink = raw_sink
        self.deadline = deadline

    def check_deadline(self):
        if self.deadline is not None and self.clock() >= self.deadline:
            raise TimeoutError('Source request budget exhausted')

    def get(self, url, params=None):
        for _ in range(4):
            result = self._get(url, params)
            if isinstance(result, bytes):
                return result
            url, params = result, None
        raise ValueError('Too many upstream redirects')

    def _get(self, url, params):
        self.check_deadline()
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or parsed.netloc not in ('cal.syoboi.jp', 'unpkg.com'):
            raise ValueError('Source host is not approved')
        if self.last is not None:
            self.sleep(max(0, 1.1 - (self.clock() - self.last)))
        with self.session.get(url, params=params, timeout=(10, 45), stream=True, allow_redirects=False,
                headers={'User-Agent':'Anime-Dashboard-F1 (+https://xh-anime.com/)'}) as response:
            # Retry belongs to the operator/scheduler, never a tight retry loop.
            response.raise_for_status()
            if response.status_code in (301,302,303,307,308):
                destination=urljoin(response.url,response.headers.get('Location',''))
                check=urlsplit(destination)
                if check.scheme!='https' or check.netloc not in ('cal.syoboi.jp','unpkg.com'):
                    raise ValueError('Unexpected source redirect')
                self.last=self.clock()
                return destination
            final = urlsplit(response.url)
            if final.scheme != 'https' or final.netloc not in ('cal.syoboi.jp', 'unpkg.com'):
                raise ValueError('Unexpected source redirect')
            chunks, size = [], 0
            for chunk in response.iter_content(65536):
                self.check_deadline()
                size += len(chunk)
                if size > MAX_BYTES:
                    raise ValueError('Source download exceeds bound')
                chunks.append(chunk)
            raw = b''.join(chunks)
            self.last = self.clock()
            self.receipts.append({'url':response.url, 'sha256':hashlib.sha256(raw).hexdigest(),
                                  'bytes':len(raw), 'received_at':datetime.now(UTC).isoformat()})
            if self.raw_sink:
                self.raw_sink(len(self.receipts), raw)
            return raw


def collect(start, end, *, client=None, previous=None, observed_at=None):
    """Full bounded bootstrap, or changes since a pinned prior bundle.

    Missing rows are not cancellation evidence. A periodic full bootstrap is
    still required; unknown/malformed rows never retain an old precise time.
    """
    client = client or SourceClient()
    observed_at = observed_at or datetime.now(UTC)
    if start.tzinfo is None or end.tzinfo is None or observed_at.tzinfo is None or not 0 < (end-start).total_seconds() <= 45*86400:
        raise ValueError('Use an aware collection time and a 1–45 day window')
    a, b = start.astimezone(JST), end.astimezone(JST)
    raw_rows = []
    if previous:
        validate_bundle(previous)
        if list(map(stamp,previous['window'])) != [start.astimezone(UTC),end.astimezone(UTC)]:
            raise ValueError('Incremental collection requires the same window; use a full refresh when rolling it')
        since = stamp(previous['observed_at'])
        if not timedelta(0) < observed_at-since <= timedelta(days=2):
            raise ValueError('Incremental baseline is too old; perform a full refresh')
        raw = client.get(SYObOI, {'Command':'ProgLookup', 'LastUpdate':(since.astimezone(JST)-timedelta(minutes=10)).strftime('%Y%m%d_%H%M%S')+'-', 'Fields':PROGRAM_FIELDS})
        raw_rows = xml_rows(raw, 'Prog', empty_is_valid=True)
    else:
        cursor = a
        while cursor < b:
            until = min(cursor+timedelta(days=3), b)
            raw = client.get(SYObOI, {'Command':'ProgLookup', 'Range':cursor.strftime('%Y%m%d_%H%M%S')+'-'+until.strftime('%Y%m%d_%H%M%S'), 'Fields':PROGRAM_FIELDS})
            raw_rows.extend(xml_rows(raw, 'Prog'))
            cursor = until
    parsed, invalid = programmes(raw_rows)
    if not previous and not raw_rows:
        raise ValueError('Empty full source window; previous observation must be retained')
    old = {row['pid']:row for row in previous['programmes']} if previous else {}
    # Explicit changes replace the original PID. Invalid changed rows invalidate
    # the previous value too, rather than silently preserving its old timestamp.
    for row in invalid:
        old.pop(row['pid'], None)
    for pid,row in parsed.items():
        prior = old.get(pid)
        if prior and row['revision'] <= prior['revision']:
            # Syoboi can mark a PID deleted without bumping Revision. Only
            # accept a later, explicit cancellation of the very same airing.
            changed = any(row[k] != prior[k] for k in ('start','end','tid','channel','episode'))
            if row['deleted'] != prior['deleted']:
                changed = changed or not row['deleted'] or (
                    stamp(row['last_update']) <= stamp(prior['last_update'])
                    or any(row[k] != prior[k] for k in ('flags','offset','warning'))
                )
            if row['revision'] < prior['revision'] or changed:
                raise ValueError('Upstream programme revision regressed or changed without a revision')
        old[pid]=row
    previous_ids = {row['pid'] for row in previous['programmes']} if previous else set()
    selected = [row for row in old.values() if start <= stamp(row['start']) < end
                or row['pid'] in parsed and (row['deleted'] or row['pid'] in previous_ids)]
    if len(selected) > MAX_PROGRAMMES:
        raise ValueError('Programme capacity exceeded')
    channels = xml_rows(client.get(SYObOI, {'Command':'ChLookup', 'Fields':'ChID,ChName,ChGID'}), 'Ch')
    tids = sorted({row['tid'] for row in selected})
    titles = []
    for pos in range(0, len(tids), 100):
        titles.extend(xml_rows(client.get(SYObOI, {'Command':'TitleLookup', 'TID':','.join(map(str,tids[pos:pos+100])), 'Fields':TITLE_FIELDS}), 'Title'))
    data_raw = client.get(BANGUMI_DATA)
    data = json.loads(data_raw)
    if not isinstance(data, dict) or not isinstance(data.get('items'), list) or len(data['items']) > 50000:
        raise ValueError('Unsupported Bangumi Data envelope')
    body = {'version':VERSION, 'observed_at':observed_at.astimezone(UTC).isoformat(),
            'window':[start.isoformat(), end.isoformat()], 'mode':'delta' if previous else 'full',
            'parent':previous['id'] if previous else None, 'receipts':client.receipts,
            'programmes':sorted(selected,key=lambda r:r['pid']), 'invalid_programmes':invalid,
            'titles':titles, 'channels':channels, 'bangumi_data':data['items'],
            'platform_meta':{key:value for key,value in data.get('siteMeta',{}).items() if isinstance(value,dict) and value.get('type')=='onair'}}
    return {'id':digest(body), **body}


def validate_bundle(bundle):
    if not isinstance(bundle, dict) or bundle.get('version') != VERSION or bundle.get('id') != digest({k:v for k,v in bundle.items() if k!='id'}):
        raise ValueError('Source bundle checksum/version mismatch')
    stamp(bundle['observed_at'])
    start, end = map(stamp, bundle['window'])
    if not timedelta(0) < end-start <= timedelta(days=45) or len(bundle['programmes']) > MAX_PROGRAMMES:
        raise ValueError('Invalid source window or capacity')
    return bundle
