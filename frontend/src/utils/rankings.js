import { validateDiscovery } from './discovery.js'

export const RANKING_VIEWS={merit:'口碑榜',score:'评分榜',follow:'关注榜',data:'数据探索'}
export const SCORE_LABELS={unrated:'尚无有效评分',missing:'评分资料缺失',unverified:'评分待核对'}
export const RANKING_SCOPES={'':'全部公共榜单',uncollected:'未核对收录',hide_completed:'隐藏已看过',active:'我的想看／在看',plan:'我的想看',watching:'我的在看',completed:'我的看过',on_hold:'我的搁置'}
const optionKeys=['board','region','year','quarter','type','tag','min_votes','sample','release','score_band','sort']
export function rankingOptions(params) {
  const view=params.get('view')||'merit',board=view==='data'?(params.get('board')||'merit'):view
  const options={board,region:'日本',year:'',quarter:'',type:'',tag:'',min_votes:board==='follow'?0:100,sample:view==='data'?'all':'eligible',release:'released',score_band:'',sort:'merit'}
  for(const key of optionKeys)if(params.has(key))options[key]=params.get(key)
  options.min_votes=Number(options.min_votes)
  const page=Number(params.get('page')||1)
  if(!Object.hasOwn(RANKING_VIEWS,view)||!['merit','score','follow'].includes(options.board)||view!=='data'&&options.board!==view
    ||[...params.keys()].some(k=>!['view','page','context','mine','data_mode',...optionKeys].includes(k)||params.getAll(k).length!==1)
    ||params.has('data_mode')&&(!['overview','works'].includes(params.get('data_mode'))||view!=='data')
    ||!['merit','popular','newest','oldest'].includes(options.sort)||view!=='data'&&options.sort!=='merit'
    ||!Object.hasOwn(RANKING_SCOPES,params.get('mine')||'')||view==='data'&&!!params.get('mine')
    ||options.year&&!/^[1-9][0-9]{3}$/.test(options.year)||!['','1','4','7','10'].includes(options.quarter)||options.quarter&&!options.year
    ||!['','TV','WEB','OVA','剧场版'].includes(options.type)||![...(board==='follow'?[0]:[100,500,1000,5000])].includes(options.min_votes)
    ||!['all','eligible'].includes(options.sample)||!['all','released'].includes(options.release)
    ||options.score_band&&!['unrated','missing','unverified',...Array.from({length:10},(_,i)=>`${i}-${i+1}`)].includes(options.score_band)
    ||view!=='data'&&(options.sample!=='eligible'||options.release!=='released'||options.score_band)
    ||!Number.isSafeInteger(page)||page<1||page>2500||! /^[1-9][0-9]*$/.test(params.get('page')||'1')||page>1&&(!params.get('context')||params.get('data_mode')==='overview'))throw new Error('浏览条件不正确，请恢复默认或重新选择条件。')
  return {view,options,page,context:params.get('context')||'',mine:params.get('mine')||'',mode:view==='data'?(params.get('data_mode')||(page>1?'works':'overview')):'works'}
}
// Rebuild from the validated public filters. Pagination signatures can be owner-bound.
export function publicRankingPath({view,options,mode}) {
  const params=new URLSearchParams({view})
  if(view==='data') params.set('data_mode',mode)
  const defaults=rankingOptions(params).options
  for(const key of optionKeys) {
    if(options[key]!==defaults[key]) params.set(key,String(options[key]))
  }
  return '/rankings?'+params.toString()
}

export function rankingQuery(options,{page=1,context=''}={}) {
  const query=new URLSearchParams()
  for(const key of optionKeys)query.set(key,String(options[key]))
  if(page>1)query.set('page',String(page))
  if(context)query.set('context',context)
  return query.toString()
}
export function rankingNavigation(current,changes) {
  const next=new URLSearchParams(current)
  for(const [key,value] of Object.entries(changes))value==null||value===''?next.delete(key):next.set(key,String(value))
  next.delete('page');next.delete('context')
  if(changes.view){
    const board=changes.view==='data'?(current.get('board')||(['merit','score','follow'].includes(current.get('view'))?current.get('view'):'merit')):changes.view
    next.set('board',board);next.set('min_votes',board==='follow'?'0':current.get('min_votes')==='0'?'100':current.get('min_votes')||'100')
    next.set('sample',changes.view==='data'?'all':'eligible');next.set('release','released');next.delete('score_band')
    if(changes.view==='data')next.delete('mine')
    else{next.delete('data_mode');next.delete('sort')}
  }else if(changes.board)next.set('min_votes',changes.board==='follow'?'0':String(changes.min_votes??100))
  if(changes.year==='')next.delete('quarter')
  return next
}
export function validateRankings(data,kind,options,page=1,{mine='',session='anonymous'}={}) {
  const fail=()=>{throw new Error('榜单资料格式或版本不一致，请重新读取。')},integer=n=>Number.isSafeInteger(n)&&n>=0
  if(data?.version!=='public-rankings.d1.v1'||data.kind!==kind||optionKeys.some(k=>data.options?.[k]!==options[k])
    ||!integer(data.matching_count)||!integer(data.eligible_count)||data.eligible_count>data.matching_count
    ||typeof data.context!=='string'||!data.context||data.context.length>2048
    ||! /^[a-f0-9]{64}$/.test(data.source?.snapshot||'')||!integer(data.source.revision)||data.source.live!==false
    ||!['archive_at','computed_at'].every(k=>Number.isFinite(Date.parse(data.source[k])))||typeof data.source.archive_name!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(data.source.as_of||'')
    ||!integer(data.catalog_coverage?.public_count)
    ||data.policy?.official_rank!==false||data.policy?.private_data_used!==Boolean(mine)||data.policy?.realtime_heat!==false
    ||!['tags','regions','types','min_votes'].every(k=>Array.isArray(data.filters?.[k]))||!['tags','regions','types'].every(k=>data.filters[k].every(v=>typeof v==='string')))fail()
  if(mine?(kind!=='list'||!Object.hasOwn(RANKING_SCOPES,mine)||data.journal_scope!==mine||data.journal_version!=='owner-rankings.d3.v1'||!Number.isSafeInteger(data.owner_id)||session!==`subject:${data.owner_id}`||data.public_count!==Math.min(100,data.eligible_count))
    :['owner_id','journal_scope','journal_version','public_count'].some(k=>Object.hasOwn(data,k)))fail()
  if(kind==='stats'||kind==='overview'){
    const s=data.statistics,n=options.sample==='eligible'?data.eligible_count:data.matching_count
    if(!s||s.sample_count!==n||s.topic_denominator!==n||s.topics_overlap!==true)fail()
    for(const key of ['years','decades','topics','scores','rating_counts'])if(!Array.isArray(s[key])||s[key].some(r=>!integer(r.count)||r.count>n))fail()
    if(!['year_unknown','topics_unknown','region_unknown','collection_unknown'].every(k=>integer(s[k])&&s[k]<=n)
      ||s.years.reduce((n,r)=>n+r.count,0)+s.year_unknown!==n||s.decades.reduce((n,r)=>n+r.count,0)+s.year_unknown!==n
      ||s.scores.reduce((n,r)=>n+r.count,0)!==n||s.rating_counts.reduce((n,r)=>n+r.count,0)!==n
      ||s.years.some(r=>!Number.isInteger(r.year))||s.topics.some(r=>typeof r.tag!=='string')||s.scores.some(r=>typeof r.key!=='string'))fail()
    if(kind==='overview'){
      validateDiscovery({version:'public-discovery.v1',results:data.results,next:null,previous:null,filters:data.filters})
      if(!integer(data.representative_count)||data.representative_count>n||data.results.length!==Math.min(4,data.representative_count)
        ||data.representative_policy?.minimum_votes!==100||data.representative_policy?.order!=='merit'||data.representative_policy?.released_only!==true||data.representative_policy?.limit!==4
        ||new Set(data.results.map(r=>r.bangumi_id)).size!==data.results.length||data.results.some(r=>r.rank!==null||r.rating_count<100||!r.score||r.metric_status?.rating!=='verified'))fail()
    }
  }else{
    validateDiscovery({version:'public-discovery.v1',results:data.results,next:null,previous:null,filters:data.filters})
    if(!integer(data.count)||data.page!==page||!integer(data.pages)||data.pages<1||page>data.pages||data.page_size!==20||data.results.length>20
      ||data.pages!==Math.max(1,Math.ceil(data.count/20))||new Set(data.results.map(r=>r.bangumi_id)).size!==data.results.length
      ||data.results.length!==Math.min(20,Math.max(0,data.count-(page-1)*20))
      ||(mine?data.count>data.public_count:data.count!==(kind==='list'?Math.min(100,data.eligible_count):options.sample==='eligible'?data.eligible_count:data.matching_count))
      ||data.results.some((r,i)=>(mine? !Number.isInteger(r.rank)||r.rank<1||r.rank>data.public_count||i>0&&r.rank<=data.results[i-1].rank : r.rank!==(kind==='list'?(page-1)*20+i+1:null))||!['rating','collection'].every(k=>['verified','missing','unverified'].includes(r.metric_status?.[k]))
        ||r.metric_status.rating!=='verified'&&(r.score!==null||r.rating_count!==null)||r.metric_status.collection!=='verified'&&r.collection_count!==null))fail()
  }
  return data
}
export const rankingTime=value=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value))
