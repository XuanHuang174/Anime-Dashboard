"""Pinned metric audit/publication. Never rewrites catalog or private data."""
from collections import Counter
from datetime import datetime,timedelta,timezone as utc
import math
from django.db import connection,transaction
from django.utils import timezone
from .catalog_refresh import digest
from .discovery_metadata import release_bounds,source_metadata
from .discovery_views import public_catalog
from .management.commands.refresh_catalog_archive import verify_archive
from .models import RecommendationAnime
from .quality_readonly import readonly_snapshot
from .ranking_models import RankingSnapshot,RankingState
from .source_pipeline import subject_rows,MAX_ARCHIVE_BYTES
from .normalization import clean_nsfw
from .taxonomy import AVAILABLE_TAGS
from .discovery_metadata import REGIONS

POLICY='public-rankings.d1.v1'
MAX_ROWS=50000
# Only fields that affect public qualification, filters or metrics. Cosmetic
# title/hosted-cover changes are hydrated live and do not invalidate a board.
FIELDS=('bangumi_id','score','rating_count','collection_count','source_release',
        'discovery_type','discovery_topics','discovery_regions','discovery_excluded')


def catalog_fingerprint():
    query=public_catalog().order_by('bangumi_id').values(*FIELDS)[:MAX_ROWS+1]
    if connection.vendor=='postgresql':
        sql,params=query.query.sql_with_params()
        with connection.cursor() as cursor:
            cursor.execute('SELECT count(*),md5(coalesce(string_agg(md5(row_to_json(s)::text),\'\' ORDER BY s.bangumi_id),\'\')) FROM ('+sql+') s',params)
            count,checksum=cursor.fetchone()
        if count>MAX_ROWS:raise ValueError('公共目录超过当前处理上限。')
        return digest([count,checksum])
    rows=list(query[:MAX_ROWS+1])
    if len(rows)>MAX_ROWS:raise ValueError('公共目录超过当前处理上限。')
    return digest(rows)


def source_score(raw):
    value=raw.get('score',raw.get('rating'))
    if isinstance(value,dict):value=value.get('score')
    if isinstance(value,bool):return None
    try:value=float(value)
    except (ValueError,TypeError,OverflowError):return None
    return value if math.isfinite(value) and 0<=value<=10 else None


def build_snapshot(archive,sha,computed_at):
    if archive.stat().st_size>MAX_ARCHIVE_BYTES:raise ValueError('来源归档超限。')
    source_at=verify_archive(archive,sha)
    if timezone.is_naive(computed_at) or not source_at<=computed_at<=timezone.now()+timedelta(minutes=5):
        raise ValueError('榜单计算时间必须含时区、晚于来源，且不能来自未来。')
    with readonly_snapshot(timeout_ms=120000):
        fingerprint=catalog_fingerprint()
        catalog=list(public_catalog().order_by('bangumi_id').values(*FIELDS)[:MAX_ROWS+1])
    if len(catalog)>MAX_ROWS:raise ValueError('公共目录超限。')
    known={r['bangumi_id']:r for r in catalog};source={};seen=set()
    with subject_rows(archive) as stream:
        for _,raw in stream:
            if not isinstance(raw,dict):raise ValueError('来源存在无法解析的条目。')
            if raw.get('type')!=2:continue
            identity=raw.get('id')
            if type(identity) is not int or not 1<=identity<=2147483647 or identity in seen:
                raise ValueError('来源动画身份重复或无效。')
            seen.add(identity)
            if len(seen)>MAX_ROWS:raise ValueError('来源动画超限。')
            if identity in known:
                metadata=source_metadata(raw)
                source[identity]=(source_score(raw),metadata['rating_count'],metadata['collection_count'],clean_nsfw(raw.get('nsfw')) is True)
    if not seen or not source:raise ValueError('来源中没有匹配的公共动画。')
    entries=[];diagnostics=Counter()
    for row in catalog:
        identity=row['bangumi_id'];observed=source.get(identity)
        score,votes,collection,source_unsafe=(observed or (None,None,None,False))
        rating_ok=(observed is not None and score is not None and votes is not None
                   and (row['score'],row['rating_count'])==(score,votes))
        collection_ok=(observed is not None and collection is not None and row['collection_count']==collection)
        rating_status='verified' if rating_ok else 'missing' if row['rating_count'] is None else 'unverified'
        collection_status='verified' if collection_ok else 'missing' if row['collection_count'] is None else 'unverified'
        start,end=release_bounds(row['source_release'])
        entries.append({'id':identity,'score':score if rating_ok and score>0 else None,
            'votes':votes if rating_ok else None,'collection':collection if collection_ok else None,
            'rating_status':rating_status,'collection_status':collection_status,
            'release_start':start.isoformat() if start else None,'release_end':end.isoformat() if end else None,
            'year':int(row['source_release'][:4]) if start else None,
            'month':int(row['source_release'][5:7]) if start and len(row['source_release'])>=7 else None,
            'type':row['discovery_type'],'tags':sorted({t for t in row['discovery_topics'].strip('|').split('|') if t in AVAILABLE_TAGS}),
            'regions':sorted({r for r in row['discovery_regions'].strip('|').split('|') if r in REGIONS}),'excluded':row['discovery_excluded'],
            'source_unsafe':source_unsafe})
        diagnostics['rating_'+rating_status]+=1;diagnostics['collection_'+collection_status]+=1
        diagnostics['date_unknown']+=start is None;diagnostics['region_unknown']+=not entries[-1]['regions']
        diagnostics['topics_unknown']+=not entries[-1]['tags'];diagnostics['type_unknown']+=not row['discovery_type']
        diagnostics['source_safety_blocked']+=source_unsafe
    if catalog_fingerprint()!=fingerprint:raise ValueError('预检期间公共目录已变化，请重新生成计划。')
    body={'policy':POLICY,'source_at':source_at.isoformat(),'archive_sha256':sha,
        'computed_at':computed_at.astimezone(utc.utc).isoformat(),'catalog_fingerprint':fingerprint,
        'entries':entries,'coverage':{'public_count':len(entries),'archive_anime_count':len(seen),
        'archive_matched_public_count':len(source),**dict(diagnostics)}}
    return {'id':digest(body),**body}


def validate_body(body):
    if body.get('policy')!=POLICY or body.get('id')!=digest({k:v for k,v in body.items() if k!='id'}):
        raise ValueError('榜单来源内容校验失败。')
    at=datetime.fromisoformat(body['source_at']);computed=datetime.fromisoformat(body['computed_at'])
    if timezone.is_naive(at) or timezone.is_naive(computed) or not at<=computed<=timezone.now()+timedelta(minutes=5):
        raise ValueError('榜单来源时间无效。')
    if not isinstance(body['entries'],list) or not 0<len(body['entries'])<=MAX_ROWS:
        raise ValueError('榜单来源数量无效。')
    return at,computed


@transaction.atomic
def publish_snapshot(body):
    at,computed=validate_body(body)
    # Short publication lock: parsing the ZIP and generating the plan happened
    # before this transaction. Concurrent catalog writes cannot publish a race.
    if connection.vendor=='postgresql':
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL lock_timeout = '3000ms'")
            cursor.execute("SET LOCAL statement_timeout = '30000ms'")
            cursor.execute('LOCK TABLE '+connection.ops.quote_name(RecommendationAnime._meta.db_table)+' IN SHARE MODE')
    if catalog_fingerprint()!=body['catalog_fingerprint']:raise ValueError('当前目录与预检计划不一致。')
    RankingState.objects.get_or_create(pk=1)
    state=RankingState.objects.select_for_update(of=('self',)).select_related('current').get(pk=1)
    if state.current and (state.current.source_at>at or state.current.computed_at>computed
        or state.current.computed_at==computed and state.current_id!=body['id']):
        raise ValueError('不能回退来源或替换同一计算时刻的榜单。')
    snapshot,_=RankingSnapshot.objects.get_or_create(pk=body['id'],defaults={'source_at':at,'computed_at':computed,'payload':body})
    if snapshot.payload!=body or snapshot.source_at!=at or snapshot.computed_at!=computed:raise ValueError('不可变榜单内容不同。')
    changed=state.current_id!=snapshot.pk
    if changed:
        state.current=snapshot;state.revision+=1;state.save(update_fields=('current','revision'))
    return {'changed':changed,'revision':state.revision,'snapshot':snapshot.pk,'public_count':len(body['entries'])}
