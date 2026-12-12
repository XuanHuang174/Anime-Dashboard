"""Batch card summaries from the existing published F1 snapshot, never a fetch."""
from collections import defaultdict

from .airing_sources import stamp


def card_schedules(source, identities, weekdays, now):
    grouped = defaultdict(list)
    unseen = defaultdict(list)
    for row in source['events']:
        if row['bangumi_id'] in identities and row['in_window']:
            grouped[row['bangumi_id']].append(row)
    for row in source['unobserved']:
        if row['bangumi_id'] in identities:
            unseen[row['bangumi_id']].append(row)
    result = {}
    for identity in identities:
        rows = grouped[identity]
        future = sorted([r for r in rows if stamp(r['start']) > now], key=lambda r:(stamp(r['start']),r['pid']))
        candidates = [r for r in future if r['canonical'] and not r['deleted'] and not r['conflict']]
        missing = [r for r in unseen[identity] if stamp(r['start']) > now]
        problems = [r for r in future if r['deleted'] or r['conflict']]
        first_problem = min([*problems,*missing], key=lambda r:stamp(r['start']), default=None)
        chosen = candidates[0] if candidates else None
        event = None
        if first_problem and (not chosen or stamp(first_problem['start']) <= stamp(chosen['start'])):
            status = ('unobserved' if first_problem in missing else
                      'conflict' if first_problem['conflict'] else 'cancelled')
        elif chosen:
            status = 'scheduled' if source['precise_ready'] else 'stale'
            event = {key:chosen[key] for key in ('episode','start','channel_name')}
        elif not source['precise_ready'] and any(r['canonical'] and not r['deleted'] for r in rows):
            chosen = max((r for r in rows if r['canonical'] and not r['deleted']), key=lambda r:stamp(r['start']))
            status = 'stale'
            event = {key:chosen[key] for key in ('episode','start','channel_name')}
        else:
            status = ('no_upcoming' if rows else 'weekday_only' if identity in weekdays else 'missing')
        result[identity] = {'status':status, 'event':event, 'href':f'/discover/{identity}',
                            'revision_pending':any(r.get('revision_pending',False) for r in rows)}
    return result
