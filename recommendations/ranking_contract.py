"""Pure ranking/filter/statistics policy. Counts refer to full matching cohorts."""
from collections import Counter
import re
from .discovery_metadata import REGIONS
from .taxonomy import AVAILABLE_TAGS

BOARDS=('merit','score','follow')
TYPES=('TV','WEB','OVA','剧场版')
VOTES=(100,500,1000,5000)
SCORE_BANDS=tuple(f'{n}-{n+1}' for n in range(10))+('unrated','missing','unverified')
PAGE_SIZE=20
TOP_LIMIT=100


def options_for(params,kind):
    allowed={'board','region','year','quarter','type','tag','min_votes','page','context','sample','release','score_band','sort'}
    if set(params)-allowed or any(len(params.getlist(k))!=1 for k in params):raise ValueError('榜单参数不正确。')
    board=params.get('board','merit')
    opts={'board':board,'region':params.get('region','日本'),'year':params.get('year',''),
        'quarter':params.get('quarter',''),'type':params.get('type',''),'tag':params.get('tag',''),
        'min_votes':params.get('min_votes','0' if board=='follow' else '100'),
        'sample':params.get('sample','eligible' if kind=='list' else 'all'),
        'release':params.get('release','released'),'score_band':params.get('score_band',''),'sort':params.get('sort','merit')}
    page=params.get('page','1')
    if (board not in BOARDS or opts['region'] not in ('any','unknown',*REGIONS)
        or opts['year'] and not re.fullmatch('[1-9][0-9]{3}',opts['year'])
        or opts['quarter'] not in ('','1','4','7','10') or opts['quarter'] and not opts['year']
        or opts['type'] not in ('',*TYPES) or opts['tag'] not in ('',*AVAILABLE_TAGS)
        or opts['min_votes'] not in (('0',) if board=='follow' else tuple(map(str,VOTES)))
        or opts['sample'] not in ('all','eligible') or opts['release'] not in ('released','all')
        or kind=='list' and (opts['sample']!='eligible' or opts['release']!='released' or opts['score_band'])
        or opts['score_band'] not in ('',*SCORE_BANDS)
        or opts['sort'] not in ('merit','popular','newest','oldest') or kind=='list' and opts['sort']!='merit'
        or not re.fullmatch('[1-9][0-9]{0,3}',page) or int(page)>2500
        or kind in ('stats','overview') and page!='1'):
        raise ValueError('榜单、年份季度、样本门槛或分布区间不正确。')
    opts['min_votes']=int(opts['min_votes'])
    return opts,int(page)


def band_for(row):
    if row['rating_status']!='verified':return row['rating_status']
    if row['score'] is None:return 'unrated'
    n=min(9,int(row['score']))
    return f'{n}-{n+1}'


def matching(entries,opts,today):
    date=today.isoformat()
    def match(r):
        return (not r['excluded'] and not r['source_unsafe'] and r['type'] in ((opts['type'],) if opts['type'] else TYPES)
            and (opts['region']=='any' or opts['region']=='unknown' and not r['regions'] or opts['region'] in r['regions'])
            and (not opts['year'] or r['year']==int(opts['year']))
            and (not opts['quarter'] or r['month'] is not None and int(opts['quarter'])<=r['month']<int(opts['quarter'])+3)
            and (not opts['tag'] or opts['tag'] in r['tags'])
            and (opts['release']=='all' or r['release_end'] is not None and r['release_end']<=date)
            and (not opts['score_band'] or band_for(r)==opts['score_band']))
    return [r for r in entries if match(r)]


def eligible(rows,opts,today):
    result=[]
    for row in rows:
        if row['release_end'] is None or row['release_end']>today.isoformat():continue
        if opts['board']=='follow':
            if row['collection_status']=='verified' and row['collection'] is not None:result.append(row)
        elif row['rating_status']=='verified' and row['score'] is not None and row['votes']>=opts['min_votes']:
            result.append(row)
    return result


def merit(row):return round((row['votes']*row['score']+700)/(row['votes']+100),6)


def ordered(rows,board):
    if board=='follow':return sorted(rows,key=lambda r:(-r['collection'],r['id']))
    if board=='score':return sorted(rows,key=lambda r:(-r['score'],-r['votes'],r['id']))
    return sorted(rows,key=lambda r:(-merit(r),-r['votes'],r['id']))


def explore_ordered(rows,sort):
    if sort=='popular':return sorted(rows,key=lambda r:(r['collection'] is None,-(r['collection'] or 0),r['id']))
    if sort in ('newest','oldest'):
        return sorted(rows,key=lambda r:(r['release_start'] is None,
            (int(r['release_start'].replace('-',''))*(-1 if sort=='newest' else 1)) if r['release_start'] else 0,r['id']))
    def key(r):
        valid=r['rating_status']=='verified' and r['score'] is not None
        group=0 if valid and r['votes']>=100 else 1 if valid else 2 if r['rating_status']=='verified' else 3 if r['rating_status']=='missing' else 4
        return group,-merit(r) if valid else 0,-(r['votes'] or 0),r['id']
    return sorted(rows,key=key)


def statistics(rows):
    n=len(rows);years=Counter(r['year'] for r in rows if r['year'] is not None)
    decades=Counter((r['year']//10)*10 for r in rows if r['year'] is not None)
    topics=Counter(tag for r in rows for tag in r['tags'])
    scores=Counter(band_for(r) for r in rows)
    vote_bins=Counter()
    for r in rows:
        count=r['votes']
        key='unknown' if count is None else '0' if count==0 else '1-99' if count<100 else '100-499' if count<500 else '500-999' if count<1000 else '1000-4999' if count<5000 else '5000+'
        vote_bins[key]+=1
    return {'sample_count':n,'years':[{'year':y,'count':c} for y,c in sorted(years.items())],
        'decades':[{'from':y,'to':y+9,'count':c} for y,c in sorted(decades.items())],
        'topics':[{'tag':t,'count':c} for t,c in sorted(topics.items(),key=lambda v:(-v[1],v[0]))],
        'topics_overlap':True,'topic_denominator':n,'year_unknown':sum(r['year'] is None for r in rows),
        'topics_unknown':sum(not r['tags'] for r in rows),'region_unknown':sum(not r['regions'] for r in rows),
        'scores':[{'key':key,'count':scores[key]} for key in SCORE_BANDS],
        'rating_counts':[{'key':key,'count':vote_bins[key]} for key in ('0','1-99','100-499','500-999','1000-4999','5000+','unknown')],
        'rated_count':sum(r['score'] is not None for r in rows),
        'rating_unverified':sum(r['rating_status']=='unverified' for r in rows),
        'collection_unknown':sum(r['collection'] is None for r in rows)}
