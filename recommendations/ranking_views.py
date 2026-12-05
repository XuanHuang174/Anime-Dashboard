"""Anonymous ranking/statistics reads from one audited public observation."""
from datetime import datetime
import math
from zoneinfo import ZoneInfo
from django.core import signing
from django.db import DatabaseError
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import permissions
from rest_framework.exceptions import APIException,ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.settings import api_settings
from .catalog_refresh import digest
from .discovery_metadata import REGIONS
from .discovery_views import public_catalog,summarize,current,LIST_FIELDS
from .quality_readonly import readonly_snapshot
from .ranking_contract import BOARDS,TYPES,VOTES,PAGE_SIZE,TOP_LIMIT,options_for,matching,eligible,ordered,statistics,explore_ordered
from .ranking_models import RankingState
from .ranking_sources import POLICY,catalog_fingerprint,validate_body
from .taxonomy import AVAILABLE_TAGS
from .season_views import private_membership

SALT='public-rankings.d1.context'
PRIVATE_SCOPES=('uncollected','hide_completed','active','plan','watching','completed','on_hold')


class RankingsChanged(APIException):
    status_code=409
    default_detail='榜单资料或浏览条件已变化，请重新读取。'
    default_code='rankings_changed'


@method_decorator(never_cache,name='dispatch')
class RankingView(APIView):
    authentication_classes=()
    permission_classes=(permissions.AllowAny,)
    http_method_names=['get','head','options']
    kind='list'
    private=False

    def handle_exception(self,exc):
        if isinstance(exc,(DatabaseError,ValueError,KeyError,TypeError)):
            return Response({'detail':'榜单来源暂未就绪或正在更新，请稍后重新读取。','code':'rankings_unavailable'},status=503)
        return super().handle_exception(exc)

    def get(self,request):
        params=request.query_params.copy()
        if self.private:
            if len(params.getlist('mine'))!=1 or params['mine'] not in PRIVATE_SCOPES:raise ValidationError('请选择有效的私人观看范围。')
            scope=params.pop('mine')[0]
        try:opts,page=options_for(params,self.kind)
        except ValueError as exc:raise ValidationError(str(exc)) from None
        today=timezone.localdate(timezone.now(),timezone=ZoneInfo('Asia/Shanghai'))
        token=request.query_params.get('context','')
        if page>1 and not token:raise ValidationError('翻页需要当前榜单凭据。')
        with readonly_snapshot():
            head=RankingState.objects.select_related('current').filter(pk=1).first()
            if not head or not head.current:raise ValueError('No observation')
            body=head.current.payload;validate_body(body)
            if body['id']!=head.current_id or datetime.fromisoformat(body['source_at'])!=head.current.source_at or datetime.fromisoformat(body['computed_at'])!=head.current.computed_at:
                raise ValueError('Invalid observation pointer')
            if catalog_fingerprint()!=body['catalog_fingerprint']:
                if token:raise RankingsChanged()
                raise ValueError('Catalog changed since publication')
            base=matching(body['entries'],opts,today);qualified=eligible(base,opts,today)
            cohort=qualified if opts['sample']=='eligible' else base
            if self.kind=='list':cohort=ordered(qualified,opts['board'])[:TOP_LIMIT]
            elif self.kind=='explore':cohort=explore_ordered(cohort,opts['sort'])
            ranked=[(index,row) for index,row in enumerate(cohort,1)]
            public_count=len(cohort)
            if self.private:
                private_ids={row['id'] for row in cohort}
                membership=private_membership(request.user,private_ids)
                def keep(row):
                    status=membership.get(row['id'],(None,None))[1]
                    return (status is None if scope=='uncollected' else status!='completed' if scope=='hide_completed'
                        else status in ('plan','watching') if scope=='active' else status==scope)
                ranked=[(index,row) for index,row in ranked if keep(row)]
            # A new reader policy invalidates pre-upgrade chronological proofs;
            # all views still share proofs when their complete options match.
            revision_parts=[POLICY,body['id'],head.revision,opts,today.isoformat(),'public-workspace.v1']
            if self.private:revision_parts.append([request.user.pk,scope,sorted(membership.items())])
            revision=digest(revision_parts)
            if token:
                try:
                    if len(token)>2048:raise ValueError('Token too long')
                    known=signing.loads(token,salt=SALT,max_age=900)
                except (signing.BadSignature,ValueError):raise RankingsChanged() from None
                if known!={'revision':revision}:raise RankingsChanged()
            else:token=signing.dumps({'revision':revision},salt=SALT)
            total=len(ranked);pages=max(1,math.ceil(total/PAGE_SIZE))
            if page>pages:raise ValidationError('该页不存在，请返回第一页。')
            representative_rows=ordered(eligible(cohort,{**opts,'board':'merit','min_votes':100},today),'merit') if self.kind=='overview' else []
            selected_pairs=list(enumerate(representative_rows[:4],1)) if self.kind=='overview' else ranked[(page-1)*PAGE_SIZE:page*PAGE_SIZE] if self.kind!='stats' else []
            selected=[row for _,row in selected_pairs]
            objects=list(public_catalog().filter(bangumi_id__in=[r['id'] for r in selected]).only(*LIST_FIELDS))
            lookup={r.bangumi_id:r for r in objects}
            if set(lookup)!={r['id'] for r in selected}:raise RankingsChanged()
            results=[]
            for index,row in selected_pairs:
                item=summarize(lookup[row['id']]);item.update(score=row['score'],rating_count=row['votes'],collection_count=row['collection'],year=row['year'],month=row['month'])
                item.update(rank=index if self.kind=='list' else None,metric_status={'rating':row['rating_status'],'collection':row['collection_status']})
                results.append(item)
            payload={'version':POLICY,'kind':self.kind,'options':opts,'context':token,
                'source':{'snapshot':body['id'],'revision':head.revision,'archive_sha256':body['archive_sha256'],
                    'archive_name':'dump-'+datetime.fromisoformat(body['source_at']).strftime('%Y-%m-%d.%H%M%S')+'Z.zip',
                    'archive_at':body['source_at'],'computed_at':body['computed_at'],'as_of':today.isoformat(),
                    'age_days':max(0,(today-datetime.fromisoformat(body['source_at']).astimezone(ZoneInfo('Asia/Shanghai')).date()).days),
                    'live':False,'mixed_or_unverified_metrics':body['coverage'].get('rating_unverified',0)>0 or body['coverage'].get('collection_unverified',0)>0},
                'catalog_coverage':body['coverage'],'matching_count':len(base),'eligible_count':len(qualified),
                'policy':{'official_rank':False,'ranking_unit':'bangumi_subject','top_limit':TOP_LIMIT,'prior_votes':100,'prior_score':7,
                    'score_display':'original_source','interest_measure':'cumulative_collection_states','realtime_heat':False,
                    'result_order':(opts['sort'] if self.kind=='explore' else 'ranking' if self.kind=='list' else None),
                    'rank_order':{'merit':['smoothed_score_desc','votes_desc','id_asc'],'score':['score_desc','votes_desc','id_asc'],'follow':['collection_desc','id_asc']}[opts['board']],
                    'released_means':'first_release_range_has_arrived_not_completed','private_data_used':self.private},
                'filters':{'boards':BOARDS,'regions':(*REGIONS,'any','unknown'),'types':TYPES,'tags':AVAILABLE_TAGS,'min_votes':VOTES}}
            if self.kind in ('stats','overview'):payload['statistics']=statistics(cohort)
            if self.kind=='overview':payload.update(results=results,representative_count=len(representative_rows),representative_policy={'minimum_votes':100,'order':'merit','released_only':True,'limit':4})
            elif self.kind=='stats':pass
            else:payload.update(results=results,count=total,page=page,pages=pages,page_size=PAGE_SIZE,
                truncated=self.kind=='list' and len(qualified)>TOP_LIMIT)
            if self.private:payload.update(owner_id=request.user.pk,journal_scope=scope,public_count=public_count,journal_version='owner-rankings.d3.v1')
        # Do not return an observation or aggregate across a concurrent safety
        # withdrawal, source switch, metric correction or scope reclassification.
        if catalog_fingerprint()!=body['catalog_fingerprint'] or RankingState.objects.filter(pk=1).values_list('revision',flat=True).first()!=head.revision or not current(objects):
            raise RankingsChanged()
        if self.private and private_membership(request.user,private_ids)!=membership:raise RankingsChanged()
        return Response(payload)


class RankingStatisticsView(RankingView):kind='stats'
class RankingExploreView(RankingView):kind='explore'
class RankingOverviewView(RankingView):kind='overview'


class RankingJournalView(RankingView):
    authentication_classes=api_settings.DEFAULT_AUTHENTICATION_CLASSES
    permission_classes=(permissions.IsAuthenticated,)
    private=True


class RankingStatusView(RankingView):
    """Small, read-only revalidation; never refreshes or publishes a source."""
    def get(self,request):
        if request.query_params:raise ValidationError('来源状态不接受浏览参数。')
        with readonly_snapshot():
            head=RankingState.objects.select_related('current').filter(pk=1).first()
            if not head or not head.current:raise ValueError('No observation')
            body=head.current.payload;validate_body(body)
            if (body['id']!=head.current_id or datetime.fromisoformat(body['source_at'])!=head.current.source_at
                or datetime.fromisoformat(body['computed_at'])!=head.current.computed_at
                or catalog_fingerprint()!=body['catalog_fingerprint']):raise ValueError('Source updating')
        if catalog_fingerprint()!=body['catalog_fingerprint'] or RankingState.objects.filter(pk=1).values_list('revision',flat=True).first()!=head.revision:raise RankingsChanged()
        return Response({'version':POLICY,'snapshot':head.current_id,'revision':head.revision,
            'as_of':timezone.localdate(timezone.now(),timezone=ZoneInfo('Asia/Shanghai')).isoformat()})
