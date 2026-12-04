"""C1 read-only source assessment; weekdays are not episode timestamps."""
from collections import Counter, defaultdict


def assess_calendar(payload, catalog, year, quarter):
    if not isinstance(payload,list) or len(payload)>14 or quarter not in (1,4,7,10):
        raise ValueError('Invalid calendar envelope or quarter.')
    candidates=defaultdict(set);invalid=0;conflicts=set()
    for group in payload:
        if not isinstance(group,dict):raise ValueError('Invalid calendar group.')
        if not isinstance(group.get('weekday'),dict):raise ValueError('Invalid weekday.')
        weekday=group['weekday'].get('id')
        items=group.get('items')
        if type(weekday) is not int or weekday not in range(1,8) or not isinstance(items,list) or len(items)>5000:
            raise ValueError('Invalid weekday group.')
        for item in items:
            if not isinstance(item,dict) or item.get('type')!=2 or type(item.get('id')) is not int or item['id']<=0:
                invalid+=1;continue
            identity=item['id'];candidates[identity].add(weekday)
            if item.get('air_weekday') not in (None,0,weekday):conflicts.add(identity)
    conflicts|={i for i,days in candidates.items() if len(days)>1}
    known={r['bangumi_id']:r for r in catalog}
    quarterly=[r for r in catalog if r.get('nsfw') is False and r.get('discovery_year')==year
               and quarter<=r.get('discovery_month',0)<quarter+3 and r.get('discovery_type') in ('TV','WEB')
               and '|日本|' in r.get('discovery_regions','') and not r.get('discovery_excluded')]
    eligible=[i for i in sorted(candidates) if i not in conflicts and i in known and known[i].get('nsfw') is False
              and known[i].get('discovery_type') in ('TV','WEB') and '|日本|' in known[i].get('discovery_regions','')
              and not known[i].get('discovery_excluded')]
    return {'contract':'season-preflight.c1.v1','year':year,'quarter':quarter,'catalog_count':len(catalog),
        'public_japan_tv_web_season_count':len(quarterly),'calendar_unique_anime':len(candidates),
        'calendar_matched_catalog':len(set(candidates)&set(known)),
        'calendar_missing_catalog':sorted(set(candidates)-set(known)),
        'calendar_conflicting_ids':sorted(conflicts),'invalid_or_nonanime_rows':invalid,
        'usable_source_weekdays':[{'bangumi_id':i,'source_weekday':next(iter(candidates[i])),'time':None,'time_zone':None} for i in eligible],
        'source_weekday_only':True,'precise_schedule_ready':False,'confirmed_cross_season_count':None,
        'unknown_release_in_catalog':sum(not r.get('discovery_year') or not r.get('discovery_month') for r in catalog)}
