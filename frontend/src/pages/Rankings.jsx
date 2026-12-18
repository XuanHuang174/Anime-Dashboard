import {freshness} from '../utils/foregroundRefresh.js'
import { RankingShare, RankingFootprint } from '../components/RankingTools.jsx'
import RankingControls from '../components/RankingControls.jsx'
import WorkspaceDisclosure from '../components/WorkspaceDisclosure.jsx'
import PublicLoading from '../components/PublicLoading.jsx'
import { useEffect,useLayoutEffect,useRef,useState } from 'react'
import { Link,useLocation,useNavigate,useSearchParams } from 'react-router-dom'
import api from '../api/api.js'
import RankingList, { RankingPagination, RankingSkeleton } from '../components/RankingList.jsx'
import DiscoveryJournalProvider from '../components/DiscoveryJournal.jsx'
import RankingOverview, { ChartConditions, OverviewSkeleton, SampleCoverage } from '../components/RankingOverview.jsx'
import BackToTop from '../components/BackToTop.jsx'
import { discoveryPosition,rememberDiscovery } from '../utils/discovery.js'
import { rankingOptions,rankingQuery,rankingNavigation,validateRankings,rankingTime,RANKING_VIEWS } from '../utils/rankings.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import '../styles/rankings.css'

export default function Rankings() {
  const session=useSeriesSession(),login=usePublicSession()
  return <RankingsWorkspace key={session} session={session} authenticated={login.authenticated&&!login.checking&&session!=='anonymous'}/>
}

function RankingsWorkspace({session,authenticated}) {
  const navigate=useNavigate(),location=useLocation(),[params,setParams]=useSearchParams()
  const root=useRef(null),target=useRef(null),pending=useRef(null),restoring=useRef(false),keyboard=useRef(false)
  const [chart,setChart]=useState('score')
  const [notice,setNotice]=useState('')
  const [attempt,retry]=useState(0),[resource,setResource]=useState({status:'loading'})
  let parsed,parseError
  try{parsed=rankingOptions(params)}catch(error){parseError=error}
  const view=parsed?.view||'merit',options=parsed?.options,mine=parsed?.mine||'',mode=parsed?.mode||'works'
  const state=mine&&!authenticated?{status:'login'}:resource.query===location.search?resource:{status:'loading'},data=state.data,ready=state.status==='ready'
  const selection=data?.options||options
  useEffect(()=>{
    if(mine&&!authenticated)return
    const controller=new AbortController(),query=location.search
    setResource({status:'loading',query})
    async function load(){
      const intent=rankingOptions(new URLSearchParams(query)),{options,page,context,mine,mode}=intent
      const get=async(kind,query)=>validateRankings((await api.get(`rankings/${mine?'mine/':kind==='list'?'':kind+'/'}?${query}${mine?'&mine='+mine:''}`,{signal:controller.signal,optionalAuth:true,connectionRetry:false})).data,kind,options,['stats','overview'].includes(kind)?1:page,{mine,session})
      let data
      if(intent.view==='data')data=await get(mode==='overview'?'overview':'explore',rankingQuery(options,{context,page:mode==='overview'?1:page}))
      else data=await get('list',rankingQuery(options,{context,page}))
      if(!controller.signal.aborted&&(!mine||session===seriesSession()))setResource({status:'ready',query,data})
    }
    load().catch(error=>{if(!controller.signal.aborted&&(!mine||session===seriesSession()))setResource({status:'error',query,error})})
    return()=>controller.abort()
  },[location.search,attempt,session,authenticated,mine])
  useLayoutEffect(()=>{
    if(pending.current?.query!==location.search)pending.current=null
    restoring.current=!pending.current&&!!discoveryPosition(location.key)
    if(pending.current?.paging)target.current?.scrollIntoView({block:'start',behavior:'instant'})
    if(!pending.current&&!restoring.current)window.scrollTo({top:0,behavior:'instant'})
    const save=()=>{if(!restoring.current)rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY})}
    const cancel=()=>{pending.current=null;restoring.current=false}
    const key=e=>{if(e.target===document.body&&['PageDown','PageUp','ArrowDown','ArrowUp','Home','End'].includes(e.key))cancel()}
    window.addEventListener('scroll',save,{passive:true});window.addEventListener('wheel',cancel,{passive:true});window.addEventListener('touchstart',cancel,{passive:true});window.addEventListener('keydown',key)
    return()=>{window.removeEventListener('scroll',save);window.removeEventListener('wheel',cancel);window.removeEventListener('touchstart',cancel);window.removeEventListener('keydown',key)}
  },[location.key])
  useLayoutEffect(()=>{
    if(state.status==='loading')return
    const savedView=discoveryPosition(location.key)
    if(restoring.current&&savedView?.chart)setChart(savedView.chart)
    const frame=requestAnimationFrame(()=>{
      const saved=discoveryPosition(location.key)
      if(restoring.current&&saved){
        window.scrollTo({top:saved.y,behavior:'instant'})
        if(saved.item){
          const row=root.current.querySelector(`[data-work-id="${saved.item}"]`)
          const link=(saved.titleLink && row?.querySelector('h3 a,h4 a')) || row?.querySelector('a')
          if(link){
            link.focus({preventScroll:true})
            const bounds=link.getBoundingClientRect()
            if(bounds.bottom<=0 || bounds.top>=window.innerHeight)link.scrollIntoView({block:'center',behavior:'instant'})
          }
        }
        else if(saved.chartFocus)root.current.querySelector(`[data-chart-key="${CSS.escape(saved.chartFocus)}"]`)?.focus({preventScroll:true})
      }
      restoring.current=false
      if(pending.current?.query===location.search){const focus=pending.current.focus;pending.current=null;target.current?.scrollIntoView({block:'start',behavior:'instant'});if(focus)target.current?.focus({preventScroll:true})}
    })
    return()=>cancelAnimationFrame(frame)
  },[state.status,location.key,attempt])
  const go=(next,paging=false,fromChart=false)=>{
    const query=next.toString()?'?'+next.toString():''
    pending.current={query,focus:keyboard.current,paging}
    if(query===location.search)retry(n=>n+1);else setParams(next,fromChart?{state:{chartReturn:location.key}}:undefined)
  }
  const update=changes=>go(rankingNavigation(params,changes))
  const switchView=key=>{
    if(view===key&&!parseError)return
    pending.current=null
    setParams(rankingNavigation(parseError ? new URLSearchParams() : params,{view:key}))
  }
  const reload=()=>{setNotice('');const next=new URLSearchParams(params);next.delete('context');next.delete('page');go(next)}
  useEffect(()=>{
    if(!ready)return
    const controller=new AbortController();let dirty=false,busy=false,dead=false,checked=Date.now()
    const hasDialog=()=>Boolean(root.current?.querySelector('dialog'))
    const refresh=()=>{
      if(hasDialog()){dirty=true;return}
      if(dead)return
      dirty=false
      if(params.has('page')||params.has('context'))reload()
      else{rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY});restoring.current=true;retry(n=>n+1)}
    }
    const check=async()=>{
      if(document.hidden||(!dirty&&Date.now()-checked<(mine?freshness.private:freshness.ranking)))return
      if(hasDialog()){dirty=true;return}
      if(busy||dead)return
      dirty=false
      busy=true
      try{
        const response=(await api.get('rankings/status/',{signal:controller.signal,optionalAuth:true,connectionRetry:false})).data
        if(response?.version!=='public-rankings.d1.v1'||typeof response.snapshot!=='string'||!Number.isInteger(response.revision)||typeof response.as_of!=='string')throw new Error('来源状态格式已变化，请重新读取。')
        if(dead)return
        if(hasDialog()){dirty=true;return}
        if(response.snapshot!==data.source.snapshot||response.revision!==data.source.revision||response.as_of!==data.source.as_of){setNotice('来源资料已更新，已保留条件重新读取。');refresh()}
        else if(mine)refresh()
        else setNotice('')
      }catch(error){if(hasDialog()){dirty=true;return}if(!dead&&!controller.signal.aborted){if(mine)setResource({status:'error',query:location.search,error});else setNotice('来源核对失败，当前显示上次结果。')}}
      finally{busy=false;checked=Date.now()}
    }
    const changed=()=>{if(mine)refresh()}
    const storage=e=>{if(e.key==='anime-dashboard:recommendation-invalidate:v1')changed()}
    const visible=()=>{if(document.visibilityState==='visible')check()}
    const observer=new MutationObserver(()=>{if(dirty&&!hasDialog())check()})
    observer.observe(root.current,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
    window.addEventListener('focus',check);document.addEventListener('visibilitychange',visible);window.addEventListener('recommendation-data-changed',changed);window.addEventListener('storage',storage)
    return()=>{dead=true;controller.abort();observer.disconnect();window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',visible);window.removeEventListener('recommendation-data-changed',changed);window.removeEventListener('storage',storage)}
  },[ready,location.search,attempt,session,mine])
  const reset=()=>go(new URLSearchParams(view==='merit'?{}:view==='data'?{view,data_mode:mode}:{view}))
  const turn=page=>{const next=new URLSearchParams(params);next.set('page',String(page));next.set('context',data.context);go(next,true)}
  const origin={pathname:'/rankings',search:location.search,key:location.key,index:window.history.state?.idx}
  const remember=e=>{const work=e.target.closest('[data-work-id]');if(work&&e.target.closest('a'))rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY,item:Number(work.dataset.workId),titleLink:!!e.target.closest('h3 a,h4 a')})}
  const error=state.error||parseError,status=error?.response?.status
  const failure=status===409?'资料版本已变化，请重新读取当前条件。':status===503?'榜单来源暂未就绪或正在更新。':status===429?'读取较频繁，请稍后重试。':error?.message||'资料暂未能读取。'
  const drill=(changes,chartFocus)=>{
    if(chartFocus)rememberDiscovery(location.key,{...discoveryPosition(location.key),chart,chartFocus,item:null,y:window.scrollY})
    go(rankingNavigation(params,{...changes,data_mode:'works'}),false,!!chartFocus)
  }
  const selectChart=value=>{setChart(value);rememberDiscovery(location.key,{...discoveryPosition(location.key),chart:value,chartFocus:null,item:null,y:window.scrollY})}
  return <main className="rankings-page" ref={root} data-query={location.search} data-ready={ready} onClickCapture={remember} onPointerDownCapture={()=>{keyboard.current=false}} onKeyDownCapture={()=>{keyboard.current=true}}>
    <header className="rankings-heading">
      <div className="workspace-title"><h1>榜单与数据</h1><Link to="/discover">完整动画目录 ↗</Link></div>
      <nav className="rankings-tabs" aria-label="榜单视图">
        {Object.entries(RANKING_VIEWS).map(([key,label])=>(
          <button type="button" key={key} aria-pressed={view===key} onClick={()=>switchView(key)}>{label}</button>
        ))}
      </nav>
    </header>
    {selection&&<RankingControls key={location.key} {...{view,mode,mine,update,reset}} options={selection} filters={data?.filters}/>}
    {notice&&<p className="rankings-update-notice" role="status">{notice}</p>}
    <div className="rankings-results-heading" ref={target} tabIndex={-1} aria-label="榜单查找结果"><h2>{RANKING_VIEWS[view]}{view!=='data'&&' · TOP 100'}</h2><span role={state.status==='loading'?undefined:'status'} aria-live={state.status==='loading'?undefined:'polite'}>{ready?view==='data'&&mode==='overview'?`${data.statistics.sample_count.toLocaleString()} 部匹配样本`:`${data.count.toLocaleString()} 部${mine?` / 公共前 ${data.public_count} 名`:view==='data'?'匹配样本':''} · 第 ${data.page} / ${data.pages} 页`:state.status==='loading'?'—':state.status==='login'?'私人范围 · 需要登录':'资料未能读取'}</span>{selection&&<button type="button" onClick={()=>{root.current.querySelector('.rankings-controls')?.scrollIntoView({block:'start',behavior:'instant'});root.current.querySelector('.rankings-controls select')?.focus({preventScroll:true})}}>调整筛选 ↑</button>}</div>
    <section className="rankings-results-panel" aria-label="榜单与样本作品">
      {state.status==='loading' && (view==='data' && mode==='overview'
        ? <PublicLoading variant="overview" label="正在核对榜单来源" onRetry={reload}><OverviewSkeleton selection={selection}/></PublicLoading>
        : <PublicLoading variant="rankings" label="正在核对榜单来源" onRetry={reload}>
            {authenticated && view!=='data' && <RankingFootprint mine={mine} loading/>}
            <RankingSkeleton featured={view!=='data' && !mine && parsed?.page===1} unranked={view==='data'}/>
          </PublicLoading>)}
      {state.status==='login'&&<div className="rankings-message"><h3>登录后，按自己的手账筛选。</h3><p>登录会返回当前榜单条件，不会自动加入想看或创建计划。</p><Link to="/login" state={{from:location}}>登录后继续 ↗</Link><button type="button" onClick={()=>update({mine:''})}>浏览公共榜单</button></div>}
      {state.status==='error'&&<div className="rankings-message" role="alert"><h3>{status===401?'登录状态已失效，请重新登录。':failure}</h3>{status===401&&<Link to="/login" state={{from:location}}>重新登录 ↗</Link>}{parseError ? <p>请切换到上方任一榜单，或恢复默认条件。</p> : <>
        <p>重新读取会保留筛选条件，从第一页开始。</p>
        <button type="button" onClick={reload}>重新读取当前条件</button>
        {mine && <button type="button" onClick={()=>update({mine:''})}>浏览公共榜单</button>}
      </>}<button type="button" onClick={reset}>恢复默认</button></div>}
      {ready&&<>
        <aside className="rankings-source workspace-source-line"><strong>{{merit:'评分与人数加权',score:'原始评分优先',follow:'累计收藏状态总量',data:'公共样本'}[view]} · 非实时</strong><WorkspaceDisclosure name="source" label="来源与规则">
        <p className="rankings-private-note workspace-note">{view==='data'?'统计始终使用公共样本；私人观看范围只筛选榜单。':'私人筛选仅采用已核对身份的手账记录；保留公共名次，不重排或从百名之外补位。'}</p>
        <p>口碑榜以 100 人、7 分为先验平滑排序；评分榜按来源原始评分排序，同分按评分人数、再按作品 ID。关注榜按想看、看过、在看、搁置、抛弃的累计收藏状态总量排序，同量按作品 ID，并非实时热度。卡片上的星标分数均为 Bangumi 原始评分。</p><p>榜单只列首播日期范围已到的正式作品，日期已到不代表完结。Top 100 是当前筛选范围内名次，并非 Bangumi 官方排名；系列中的不同条目分别计算。数据探索默认概览完整样本；浏览作品默认口碑优先，保留低样本、无评分和资料缺失条目。可另选首播新旧或累计收藏量排序，日期不明放在日期排序末尾。</p>
        <p>归档 {data.source.archive_name} · 归档时间：{rankingTime(data.source.archive_at)}（北京时间）；计算：{rankingTime(data.source.computed_at)}；口径日期：{data.source.as_of}。</p><p>匹配 {data.matching_count.toLocaleString()} 部，{data.eligible_count.toLocaleString()} 部符合当前参考榜单条件。数据概览统计完整所选样本，代表作品另按至少 100 人有效评分筛选；完整浏览保留低样本、无评分及资料缺失条目。</p><p>全目录公开条目 {data.catalog_coverage.public_count.toLocaleString()} · 评分待补 {data.catalog_coverage.rating_missing||0} · 待核对 {data.catalog_coverage.rating_unverified||0}。</p><code>{data.source.snapshot}</code></WorkspaceDisclosure><div className="ranking-links"><button className="rankings-source-reload" type="button" onClick={reload}>核对最新来源 ↻</button><RankingShare key={location.search} intent={parsed}/></div></aside>
        {view==='data'&&<><div className="workspace-data-modes" aria-label="数据探索视图"><button type="button" aria-pressed={mode==='overview'} onClick={()=>{if(mode!=='overview')update({data_mode:'overview'})}}>数据概览</button><button type="button" aria-pressed={mode==='works'} onClick={()=>{if(mode!=='works')drill({})}}>浏览作品</button>
          {mode==='works' && discoveryPosition(location.state?.chartReturn)?.chartFocus &&
            <button type="button" className="chart-return" onClick={()=>navigate(-1)}>← 返回图表</button>}
          {mode==='overview' && <SampleCoverage statistics={data.statistics}/>}
        </div><ChartConditions {...{selection,update}}/></>}
        {view==='data'&&mode==='overview'?<DiscoveryJournalProvider items={data.results}><RankingOverview data={data} origin={origin} onDrill={drill} chart={chart} onChart={selectChart} onReset={reset}/></DiscoveryJournalProvider>:<>
        {data.results.length?<DiscoveryJournalProvider items={data.results}>
          {authenticated && view!=='data' && <RankingFootprint mine={mine} update={update}/>}
          <RankingList items={data.results} view={view} origin={origin}/></DiscoveryJournalProvider>:<div className="rankings-message">
            <h3>{mine?'当前手账范围内没有匹配作品。':'这些条件下暂没有匹配作品。'}</h3>
            <p>{mine?'返回公共榜单会保留题材、年份等公共条件。':'试试放宽筛选条件，或恢复默认范围。'}</p>
            {mine ? <button type="button" onClick={()=>update({mine:''})}>返回公共榜单 ↗</button>
              : <button type="button" onClick={reset}>恢复默认</button>}
            {view!=='data'&&<button type="button" onClick={()=>update({view:'data'})}>查看数据探索</button>}
          </div>}
        <RankingPagination page={data.page} pages={data.pages} turn={turn}/>
        </>}
      </>}
    </section><BackToTop theme="memphis"/>
  </main>
}
