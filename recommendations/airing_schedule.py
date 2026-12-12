"""Public preflight/publication and bounded reads. F3 refreshes opted-in
derived calendars after publication commits; source reads never write or fetch.
"""
from collections import Counter, defaultdict
from datetime import timedelta
import re
import unicodedata
from zoneinfo import ZoneInfo

from django.db import transaction
from django.utils import timezone

from .adult_policy import PROHIBITED_IDENTITIES
from .airing_sources import stamp, integer, validate_bundle
from .catalog_refresh import digest

POLICY = 'public-airing.f1.v1'
CATALOG_FIELDS = ('bangumi_id','title_zh','title_jp','nsfw','discovery_excluded',
                  'discovery_regions','discovery_type','discovery_year','discovery_month')
MAX_AGE = timedelta(hours=24)
SHANGHAI = ZoneInfo('Asia/Shanghai')


def name(value):
    # Never remove season numbers, punctuation, part labels or specials.
    return ' '.join(unicodedata.normalize('NFKC', value or '').casefold().split())


def eligible(row):
    return (type(row.get('bangumi_id')) is int and row['bangumi_id'] > 0
            and row['bangumi_id'] not in PROHIBITED_IDENTITIES and row.get('nsfw') is False
            and not row.get('discovery_excluded') and '|日本|' in row.get('discovery_regions','')
            and row.get('discovery_type') in ('TV','WEB'))


def catalog_digest(rows):
    return digest(sorted(rows, key=lambda row:row['bangumi_id'] or 0))


def cycle(rule):
    if isinstance(rule,str):
        match=re.fullmatch(r'R/([^/]+)/(P(?:0D|1D|7D|1M))',rule)
        if match:
            try:return {'anchor':stamp(match[1]).isoformat(),'interval':match[2]}
            except ValueError:pass
    return None


def bridge_items(items, catalog):
    """Bangumi Data's explicit site=bangumi ID is a bridge, never another site's ID."""
    results, pending, duplicates = {}, [], set()
    for item in items:
        if not isinstance(item, dict) or item.get('lang') != 'ja' or item.get('type') not in ('tv','web'):
            continue
        ids = [site.get('id') for site in item.get('sites',[]) if isinstance(site,dict) and site.get('site')=='bangumi']
        if not ids:
            continue
        identity = None
        try:
            if len(ids) != 1:
                raise ValueError('ambiguous_bangumi_bridge')
            identity = integer(ids[0], 1)
            row = catalog.get(identity)
            if not row:
                continue
            begin = stamp(item.get('begin')).astimezone(ZoneInfo('Asia/Tokyo'))
            if not name(item.get('title')) or name(row['title_jp']) != name(item.get('title')):
                raise ValueError('catalog_original_title_mismatch')
            if (row['discovery_year'],row['discovery_month']) != (begin.year,begin.month):
                raise ValueError('catalog_release_month_mismatch')
            if row['discovery_type'].lower() != item['type']:
                raise ValueError('catalog_format_mismatch')
            if identity in results or identity in duplicates:
                duplicates.add(identity)
                raise ValueError('duplicate_bangumi_bridge')
            results[identity] = {'id':identity, 'title':item['title'], 'year':begin.year, 'month':begin.month,
                                 'broadcast':item.get('broadcast',''), 'sites':item.get('sites',[])}
        except (ValueError,TypeError,AttributeError) as exc:
            pending.append({'bangumi_id':identity,'title':str(item.get('title',''))[:500],
                            'reason':str(exc) if isinstance(exc,ValueError) else 'invalid_bridge'})
            # A repeated ID invalidates both copies, not just the latter.
            if identity in results:
                results.pop(identity, None)
    return results, pending


def build_schedule(bundle, rows, channels, *, overrides=(), weekdays=(), year, quarter):
    validate_bundle(bundle)
    if type(year) is not int or not 1900 <= year <= 2200 or quarter not in (1,4,7,10):
        raise ValueError('Invalid reporting quarter')
    at = stamp(bundle['observed_at'])
    if at > timezone.now()+timedelta(minutes=5):
        raise ValueError('Source observation comes from the future')
    catalog = {row['bangumi_id']:row for row in rows if eligible(row)}
    if len(rows) > 100000 or len(catalog) != sum(eligible(row) for row in rows):
        raise ValueError('Catalog duplicate/capacity error')
    if not isinstance(channels,dict) or not channels or len(channels)>500:
        raise ValueError('A reviewed TV-channel ID/name policy is required')
    channel_rows = {str(integer(r.get('ChID'),1)):r.get('ChName','') for r in bundle['channels']}
    approved_channels = {}
    for key,label in channels.items():
        integer(key,1)
        if not isinstance(label,str) or not label or len(label)>100:
            raise ValueError('Invalid TV channel policy')
        # A renamed/reassigned upstream channel must be reviewed before use.
        if channel_rows.get(key) == label:
            approved_channels[int(key)] = label
    bridge, bridge_pending = bridge_items(bundle['bangumi_data'],catalog)
    index = defaultdict(set)
    for identity,item in bridge.items():
        index[(name(item['title']),item['year'],item['month'])].add(identity)
    mappings, pending, candidates = {}, [], {}
    source_titles = {}
    for title in bundle['titles']:
        tid = integer(title.get('TID'),1)
        if tid in source_titles:
            raise ValueError('Duplicate Syoboi title')
        source_titles[tid] = title
        try:
            key = (name(title.get('Title')),integer(title.get('FirstYear'),1900,2200),integer(title.get('FirstMonth'),1,12))
            matches = sorted(index.get(key,())) if title.get('Cat') in ('1','10') else []
        except ValueError:
            matches = []
        candidates[tid] = matches
        if len(matches)==1:
            mappings[tid] = {'tid':tid,'bangumi_id':matches[0],'method':'exact_original_month_bridge','source_title_hash':digest(title)}
        else:
            catalog_candidates = [i for i,row in catalog.items() if name(row['title_jp'])==name(title.get('Title'))]
            pending.append({'tid':tid,'title':str(title.get('Title',''))[:500], 'category':title.get('Cat'),
                            'catalog_candidates':catalog_candidates,
                            'candidates':matches,'reason':'ambiguous_mapping' if matches else 'unmatched_mapping'})
    if not isinstance(overrides,(list,tuple)) or len(overrides)>1000:
        raise ValueError('Invalid reviewed mappings')
    seen = set()
    for review in overrides:
        if not isinstance(review,dict) or set(review)!={'tid','bangumi_id','source_title_hash','reason'}:
            raise ValueError('Manual mapping must include pinned title evidence and reason')
        tid,identity = review['tid'],review['bangumi_id']
        if (type(tid) is not int or tid in seen or tid not in source_titles or type(identity) is not int or identity not in catalog
            or review['source_title_hash'] != digest(source_titles[tid]) or not isinstance(review['reason'],str) or not 10<=len(review['reason'])<=500):
            raise ValueError('Reviewed mapping is stale, duplicate or outside public catalog')
        seen.add(tid)
        mappings[tid] = {**review,'method':'reviewed_mapping'}
    # Many source titles mapping to one work can indicate split cours. An
    # episode offset must NOT be guessed; hold all such identities for review.
    inverse = Counter(m['bangumi_id'] for m in mappings.values())
    conflicted_ids = {identity for identity,count in inverse.items() if count>1}
    for tid,mapping in list(mappings.items()):
        if mapping['bangumi_id'] in conflicted_ids:
            mappings.pop(tid)
            pending.append({'tid':tid,'candidates':[mapping['bangumi_id']],'reason':'multiple_source_titles_for_work'})
    pending = [row for row in pending if row['tid'] not in mappings]
    start,end = map(stamp,bundle['window'])
    events, rejected = [], Counter()
    for row in bundle['programmes']:
        mapping = mappings.get(row['tid'])
        if not mapping:
            rejected['unmapped'] += 1; continue
        if row['channel'] not in approved_channels:
            rejected['unreviewed_or_non_tv_channel'] += 1; continue
        if row['rerun']:
            rejected['rerun'] += 1; continue
        if row['episode'] is None:
            rejected['unknown_episode_or_special'] += 1; continue
        # Warn=1 means a changed time / no broadcast last week, not cancellation.
        if row['warning'] not in ('','0','1'):
            rejected['source_warning'] += 1; continue
        in_window = start <= stamp(row['start']) < end
        if not in_window:
            rejected['outside_window'] += 1
        identity = mapping['bangumi_id']
        events.append({**row,'bangumi_id':identity,'channel_name':approved_channels[row['channel']],
                       'key':f'syoboi:{row["pid"]}', 'kind':'japan_tv', 'precision':'source_episode', 'in_window':in_window,
                       'source_url':f'https://cal.syoboi.jp/tid/{row["tid"]}/time?Filter=1#'+str(row['pid']),
                       'display_date':stamp(row['start']).astimezone(SHANGHAI).date().isoformat()})
    # Equal identity/channel/episode but different PIDs/times is not resolved by
    # picking the latest/earliest. Preserve candidates, block the canonical row.
    groups = defaultdict(list)
    for event in events:
        if not event['deleted']:
            groups[(event['bangumi_id'],event['episode'],event['channel'])].append(event)
    conflicts = {key for key,value in groups.items() if len(value)>1}
    for event in events:
        event['conflict'] = (event['bangumi_id'],event['episode'],event['channel']) in conflicts
    canonical = {}
    blocked = {key[:2] for key in conflicts}
    for event in sorted(events,key=lambda r:(r['start'],r['channel'],r['pid'])):
        key = (event['bangumi_id'],event['episode'])
        if event['in_window'] and not event['deleted'] and key not in blocked:
            canonical.setdefault(key,event['key'])
    cycles, platforms = [], []
    for identity,item in sorted(bridge.items()):
        rule=cycle(item['broadcast'])
        if rule:
            cycles.append({'bangumi_id':identity,**rule,'precision':'cycle_reference','source':'bangumi-data'})
        for site in item['sites']:
            meta=bundle.get('platform_meta',{}).get(site.get('site'),{})
            if meta.get('type')!='onair':continue
            rule=cycle(site.get('broadcast'))
            try:begin=stamp(site['begin']).isoformat() if site.get('begin') else None
            except ValueError:begin=None
            regions=site.get('regions',meta.get('regions',[]))
            if not isinstance(regions,list) or any(not isinstance(v,str) or len(v)>20 for v in regions):continue
            platforms.append({'bangumi_id':identity,'site':site['site'],'site_title':str(meta.get('title',''))[:100],
                              'regions':regions,'begin':begin,'cycle':rule,'precision':'platform_reference','source':'bangumi-data'})
    active = {row['bangumi_id'] for row in events if row['key'] in canonical.values() and stamp(row['start']) >= at}
    cycle_ids = {row['bangumi_id'] for row in cycles} | {row['bangumi_id'] for row in platforms if row['cycle']}
    weekday_ids = {row['bangumi_id'] for row in weekdays if row.get('weekday') in range(1,8)}
    cohort = {i for i,row in catalog.items() if row['discovery_year']==year and quarter<=row['discovery_month']<quarter+3}
    conflict_ids = conflicted_ids | {key[0] for key in blocked}
    coverage = []
    for identity in sorted(cohort):
        status = ('conflict' if identity in conflict_ids else 'scheduled' if identity in active
                  else 'cycle_only' if identity in cycle_ids else 'weekday_only' if identity in weekday_ids else 'missing')
        exact_titles = [tid for tid,title in source_titles.items() if name(title.get('Title'))==name(catalog[identity]['title_jp'])]
        reasons = []
        if status != 'scheduled':
            reasons = (['mapping_requires_review'] if exact_titles and not any(m['bangumi_id']==identity for m in mappings.values())
                       else ['no_usable_future_tv_episode_in_window'])
        coverage.append({'bangumi_id':identity,'title':catalog[identity]['title_zh'], 'status':status,
                         'exact_title_candidates':exact_titles,'review_reasons':reasons})
    report = {'year':year,'quarter':quarter,'cohort_size':len(cohort), 'coverage':dict(Counter(row['status'] for row in coverage)),
              'works':coverage,'cross_season_scheduled':sorted(active-cohort),'mapped_titles':len(mappings),
              'pending_mappings':pending,'bridge_pending':bridge_pending,'programme_rejections':dict(rejected),
              'reviewable_source_titles':sum(bool(row.get('catalog_candidates') or row.get('candidates')) for row in pending),
              'invalid_programmes':bundle['invalid_programmes'],'conflicting_episode_channels':len(conflicts),
              'canonical_episodes':len(canonical),'future_canonical_episodes':sum(row['key'] in canonical.values() and stamp(row['start'])>=at for row in events),
              'channel_rows':len(events),'platform_references':len(platforms),
              'unavailable_policy_channels':sorted(set(channels)-{str(key) for key in approved_channels})}
    body = {'policy':POLICY,'observed_at':at.isoformat(),'source_bundle':bundle['id'],'source_receipts':bundle['receipts'],
            'window':bundle['window'],'catalog_hash':catalog_digest(rows),'channels':channels,
            'mappings':sorted(mappings.values(),key=lambda r:r['tid']), 'events':sorted(events,key=lambda r:r['pid']),
            'canonical':sorted(canonical.values()),'cycles':cycles,'platforms':platforms,'report':report}
    return {'id':digest(body),**body}


def isolate_episode_revisions(previous, current):
    """Quarantine local Count edits; never reassign a published PID's identity.

    Keep both pieces of evidence in the immutable snapshot. Pending revisions
    survive missing observations and cannot be silently accepted next cycle.
    Work/channel changes and widespread edits retain the global publication guard.
    """
    if not previous:
        return current
    import copy
    old = {r['key']:r for r in previous['events']}
    pending = {r['before']['key']:r for r in previous['report'].get('episode_revisions',[])}
    for key,review in pending.items():
        old[key] = review['before']
    candidates = {r['key']:r for r in current['events']}
    reviews = {}
    for key,row in candidates.items():
        before = old.get(key)
        if not before or before['episode'] == row['episode']:
            continue
        if any(before[k] != row[k] for k in ('bangumi_id','channel','tid')):
            continue  # Existing identity conflict guard will reject publication.
        reviews[key] = {'before':before,'after':row,
            'first_observed_at':pending.get(key,{}).get('first_observed_at',current['observed_at'])}
    start,end = map(stamp,current['window'])
    for key,review in pending.items():
        if key not in candidates and start <= stamp(review['before']['start']) < end:
            reviews[key] = review
    if len(reviews)>10:
        raise ValueError('Too many episode identity revisions for local isolation')
    if not reviews:
        return current
    result = copy.deepcopy(current)
    affected = {(r['before']['bangumi_id'], r[side]['episode']) for r in reviews.values() for side in ('before','after')}
    result['events'] = [copy.deepcopy(reviews.get(r['key'],{}).get('before',r)) for r in result['events']]
    present = {r['key'] for r in result['events']}
    result['events'] += [copy.deepcopy(r['before']) for key,r in reviews.items() if key not in present]
    blocked = set()
    for row in result['events']:
        if (row['bangumi_id'],row['episode']) in affected:
            row['conflict'] = True
            row['revision_pending'] = True
            blocked.add(row['key'])
    result['canonical'] = [key for key in result['canonical'] if key not in blocked]
    result['report']['episode_revisions'] = list(reviews.values())
    result['report']['canonical_episodes'] = len(result['canonical'])
    result['report']['future_canonical_episodes'] = sum(r['key'] in result['canonical'] and stamp(r['start']) >= stamp(result['observed_at']) for r in result['events'])
    affected_ids = {identity for identity,_ in affected}
    for row in result['report']['works']:
        if row['bangumi_id'] in affected_ids:
            row['status'] = 'conflict'
            row['review_reasons'] = ['episode_number_revised']
    result['report']['coverage'] = dict(Counter(r['status'] for r in result['report']['works']))
    result['id'] = digest({k:v for k,v in result.items() if k!='id'})
    return result


def schedule_changes(previous, current):
    """Absence means unobserved, never stopped. Explicit source deletions cancel."""
    before = {row['key']:row for row in previous['events']} if previous else {}
    after = {row['key']:row for row in current['events']}
    result = {'added':[], 'rescheduled':[], 'cancelled':[], 'unobserved':[], 'identity_conflicts':[]}
    for key,row in after.items():
        old = before.get(key)
        if old and any(old[k]!=row[k] for k in ('bangumi_id','episode','channel')):
            result['identity_conflicts'].append(key)
        elif row['deleted'] and (not old or not old['deleted']):
            result['cancelled'].append(key)
        elif not old:
            result['added'].append(key)
        elif (row['start'],row['end']) != (old['start'],old['end']):
            result['rescheduled'].append(key)
    result['unobserved'] = sorted(set(before)-set(after))
    return result


@transaction.atomic
def publish_schedule(body, *, expected_revision, catalog_rows, reconcile=True):
    from .airing_models import AiringSnapshot, AiringState
    if body.get('policy') != POLICY or body.get('id') != digest({k:v for k,v in body.items() if k!='id'}):
        raise ValueError('Schedule checksum/version mismatch')
    at = stamp(body['observed_at'])
    if not timezone.now()-MAX_AGE <= at <= timezone.now()+timedelta(minutes=5):
        raise ValueError('Only fresh complete observations can be published')
    AiringState.objects.get_or_create(pk=1)
    state = AiringState.objects.select_for_update(of=('self',)).select_related('current').get(pk=1)
    if state.current_id == body['id']:
        return {'changed':False,'revision':state.revision,'snapshot':state.current_id}
    if state.revision != expected_revision or state.current and state.current.observed_at >= at:
        raise ValueError('Published schedule changed or source observation is not newer; prepare another plan')
    if catalog_digest(catalog_rows()) != body['catalog_hash']:
        raise ValueError('Public catalog changed; prepare another plan')
    changes=schedule_changes(state.current.body if state.current else None,body)
    if changes['identity_conflicts']:
        raise ValueError('Source PID changed episode/work identity; review before publishing')
    if state.current:
        current_keys={row['key'] for row in body['events']}
        unseen={row['key']:row for row in [*state.current.body['events'],*state.current.changes.get('unobserved_rows',[])] if row['key'] not in current_keys}
        a,b=map(stamp,body['window'])
        changes['unobserved_rows']=[row for row in unseen.values() if a<=stamp(row['start'])<b]
    else:changes['unobserved_rows']=[]
    row,created = AiringSnapshot.objects.get_or_create(pk=body['id'],defaults={'observed_at':at,'body':body,'previous':state.current,'changes':changes})
    if not created and row.body != body:
        raise ValueError('Immutable snapshot contents differ')
    state.current = row; state.revision += 1; state.save(update_fields=('current','revision'))
    # Public publication commits independently of per-owner derived ledgers.
    # Failed reconciliation leaves feeds fail-closed and can be retried by CLI.
    from anime.airing_calendar import sync_all
    if reconcile:
        transaction.on_commit(sync_all, robust=True)
    return {'changed':True,'revision':state.revision,'snapshot':row.pk}


def read_schedule(*, now=None, within_snapshot=False):
    """Internal F2 foundation. Stale observations remain visible as reference.

    A read never fetches, writes, guesses another episode or marks anyone seen.
    Current catalog boundaries are checked even if publication predates removal.
    """
    from .airing_models import AiringState
    from .discovery_views import public_catalog
    from .quality_readonly import readonly_snapshot
    from contextlib import nullcontext
    now = now or timezone.now()
    with (nullcontext() if within_snapshot else readonly_snapshot()):
        state = AiringState.objects.select_related('current').filter(pk=1).first()
        if not state or not state.current:
            return {'policy':POLICY,'status':'missing','events':[],'unobserved':[],'cycles':[],'platforms':[],'revision':0,'precise_ready':False}
        body = state.current.body
        if body.get('policy')!=POLICY or body['id']!=state.current_id or body['id'] != digest({k:v for k,v in body.items() if k!='id'}):
            raise ValueError('Published schedule checksum mismatch')
        unobserved=state.current.changes.get('unobserved_rows',[])
        identities = {row['bangumi_id'] for row in body['events']} | {row['bangumi_id'] for row in body['cycles']} | {row['bangumi_id'] for row in body['platforms']} | {row['bangumi_id'] for row in unobserved}
        allowed = {row['bangumi_id'] for row in public_catalog().filter(bangumi_id__in=identities).values(*CATALOG_FIELDS) if eligible(row)}
        a,b=map(stamp,body['window'])
        fresh = timedelta(minutes=-5) <= now-stamp(body['observed_at']) <= MAX_AGE and a<=now<b
        canonical = set(body['canonical'])
        return {'policy':POLICY,'status':'fresh' if fresh else 'stale','revision':state.revision,
                'snapshot':body['id'],'observed_at':body['observed_at'],'window':body['window'],'precise_ready':fresh,
                'events':[{**row,'canonical':row['key'] in canonical,'reference_only':not fresh} for row in body['events'] if row['bangumi_id'] in allowed],
                'unobserved':[row for row in unobserved if row['bangumi_id'] in allowed],
                'cycles':[row for row in body['cycles'] if row['bangumi_id'] in allowed],
                'platforms':[row for row in body['platforms'] if row['bangumi_id'] in allowed]}
