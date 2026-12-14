import SeasonControls, { SeasonSources } from '../components/SeasonControls.jsx'
import PublicLoading from '../components/PublicLoading.jsx'
import { useEffect,useLayoutEffect,useRef,useState } from 'react'
import { Link,useLocation,useSearchParams } from 'react-router-dom'
import api from '../api/api.js'
import { DiscoveryFailure,RatedPoster,catalogPosition,restoreCatalog } from './Discover.jsx'
import DiscoveryJournalProvider,{ DiscoveryJournalAction } from '../components/DiscoveryJournal.jsx'
import BackToTop from '../components/BackToTop.jsx'
import Broadcast from './Broadcast.jsx'
import SeasonHeader from '../components/SeasonHeader.jsx'
import { distinctOriginalTitle,discoveryPosition,rememberDiscovery } from '../utils/discovery.js'
import { currentSeason,SEASON_NAMES,seasonOptions,validateSeason,WEEKDAYS,seasonAiringSummary } from '../utils/season.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import '../styles/discovery.css'
import '../styles/discovery-b2.css'
import '../styles/season.css'

const layoutKey = 'season.layout'
function preferredLayout() {
  try { return localStorage.getItem(layoutKey) === 'posters' ? 'posters' : 'cards' }
  catch { return 'cards' }
}

function SeasonSkeletons() {
  return <div className="season-grid" aria-hidden="true">
    {Array.from({length: 10}, (_, i) => <div className="season-placeholder" key={i}>
      <div className="season-art"><i/><b/></div>
      <div className="season-card-copy"><b/><b/><b/><b/></div>
      <div className="season-card-actions"><b/><b/></div>
    </div>)}
  </div>
}

function SeasonCard({item,origin,source,now,reference=false}) {
  const linkState={discoveryReturn:origin}
  const schedule=seasonAiringSummary(item,source,now)
  const summary = schedule.time ? <>
    <span>{schedule.episode}</span>
    <small>{schedule.time}{schedule.channel && <span className="season-channel"> · {schedule.channel}</span>}</small>
  </> : schedule.label
  const rating = item.score ? item.score.toFixed(1) : '暂无评分'
  const sample = item.rating_count == null ? '评分人数待补' : `${item.rating_count.toLocaleString('zh-CN')} 人评分`
  const smallSample = item.rating_count != null && item.rating_count < 100 && Boolean(item.score)
  return <article className={`season-card${reference?' is-reference':''}`} data-work-id={item.bangumi_id}>
    <div className="season-art">
      <div className="season-picture">
        <Link className="season-cover" to={item.href} state={linkState} aria-label={`查看${item.title}的作品资料，Bangumi ${rating}`}>
          <RatedPoster item={item} rating={rating} />
        </Link>
        <Link className="season-info" to={item.href} state={linkState} title="查看资料" aria-label={`查看资料 · ${item.title}`}>↗</Link>
      </div>
      <p>Bangumi <span style={{display:'inline-block'}}>{sample}</span>{smallSample && <strong>样本较少</strong>}</p>
    </div>
    <div className="season-card-copy"><span className="season-card-period">{item.release||item.season||item.year||'开播日期待补'} · {item.type||'类型待补'}</span>
      <h3 title={item.title}><Link to={item.href} state={linkState}>{item.title}</Link></h3>
      {distinctOriginalTitle(item) && <p className="season-original" title={item.original}>{item.original}</p>}
      <p className="season-card-tags">{item.tags.slice(0,3).join(' / ')||'题材待补充'}</p>
      <div className={`season-card-weekday${schedule.stale ? ' is-stale' : schedule.detail ? ' has-event' : ''}`}>
        {schedule.href ? <Link to={schedule.href} state={{...linkState, openAiring:true}}
          title={schedule.detail || schedule.label} aria-label={`查看放送 ↗，${schedule.label} ${schedule.detail}`}>
          {summary}<span aria-hidden="true">↗</span>
        </Link> : summary}
      </div>
    </div>
    <div className="season-card-actions">
      <DiscoveryJournalAction item={item} secondary compact/>
    </div>
  </article>
}

export default function Season() {
  const session=useSeriesSession(),login=usePublicSession()
  const [params]=useSearchParams()
  if(params.get('view')==='week')return <Broadcast key={session}/>
  return <SeasonWorkspace key={session} session={session} authenticated={login.authenticated&&!login.checking&&session!=='anonymous'}/>
}

function SeasonWorkspace({session,authenticated}) {
  const location=useLocation(),[params,setParams]=useSearchParams(),opts=seasonOptions(params)
  const mine=params.get('mine')||''
  const root=useRef(null),target=useRef(null),pending=useRef(null),restoring=useRef(false),keyboard=useRef(false)
  const [attempt,retry]=useState(0),[resource,setResource]=useState({status:'loading',query:location.search})
  const [now,setNow]=useState(Date.now)
  const [layout,setLayout]=useState(preferredLayout)
  const switchLayout=next=>{
    if(next===layout)return
    try { localStorage.setItem(layoutKey,next) } catch { /* Preferences are optional. */ }
    setLayout(next)
  }
  const state=mine&&!authenticated?{status:'login'}:resource.query===location.search?resource:{status:'loading'}
  const data=state.data,ready=state.status==='ready',selection=data?.options||opts
  useEffect(()=>{
    // Refresh labels as time passes without polling the database.
    const refresh=()=>setNow(Date.now()),timer=setInterval(refresh,60000)
    document.addEventListener('visibilitychange',refresh)
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[])
  useEffect(()=>{
    if(mine&&!authenticated){setResource({status:'login',query:location.search});return}
    const controller=new AbortController()
    setResource({status:'loading',query:location.search})
    api.get(`season/${mine?'mine/':''}${location.search}`,{signal:controller.signal,optionalAuth:true,connectionRetry:false}).then(({data})=>{
      if(!controller.signal.aborted&&(!mine||session===seriesSession()))setResource({status:'ready',query:location.search,data:validateSeason(data,{session,mine})})
    }).catch(error=>{if(!controller.signal.aborted)setResource({status:'error',query:location.search,error})}).finally(()=>{
      if(!controller.signal.aborted&&session!==seriesSession())window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))
    })
    return()=>controller.abort()
  },[location.search,attempt,session,authenticated,mine])
  useEffect(()=>{
    if(!mine||!authenticated)return
    let dirty=false
    // During the two-step handoff the replacement dialog mounts before its
    // showModal effect; count mounted dialogs so that gap cannot discard it.
    const hasDialog=()=>Boolean(root.current?.querySelector('dialog'))
    const refresh=()=>{
      if(hasDialog()){dirty=true;return}
      dirty=false
      if(params.has('page')||params.has('snapshot')){
        const next=new URLSearchParams(params);next.delete('page');next.delete('snapshot')
        pending.current={query:next.toString()?'?'+next.toString():'',focus:false};setParams(next,{replace:true})
      }else{
        rememberDiscovery(location.key,{y:window.scrollY});restoring.current=true;retry(n=>n+1)
      }
    }
    const observer=new MutationObserver(()=>{if(dirty&&!hasDialog())refresh()})
    observer.observe(root.current,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
    const storage=e=>{if(e.key==='anime-dashboard:recommendation-invalidate:v1')refresh()}
    window.addEventListener('focus',refresh);window.addEventListener('recommendation-data-changed',refresh);window.addEventListener('storage',storage)
    return()=>{observer.disconnect();window.removeEventListener('focus',refresh);window.removeEventListener('recommendation-data-changed',refresh);window.removeEventListener('storage',storage)}
  },[location.search,mine,authenticated])
  useLayoutEffect(()=>{
    restoring.current=!pending.current&&!!discoveryPosition(location.key)
    if(!pending.current&&!restoring.current)window.scrollTo({top:0,behavior:'instant'})
    const save=()=>{if(!restoring.current)rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY})}
    const cancel=()=>{pending.current=null;restoring.current=false}
    const onKey=e=>{if(e.target===document.body&&['PageDown','PageUp','ArrowDown','ArrowUp','Home','End'].includes(e.key))cancel()}
    window.addEventListener('scroll',save,{passive:true});window.addEventListener('wheel',cancel,{passive:true});window.addEventListener('touchstart',cancel,{passive:true});window.addEventListener('keydown',onKey)
    return()=>{window.removeEventListener('scroll',save);window.removeEventListener('wheel',cancel);window.removeEventListener('touchstart',cancel);window.removeEventListener('keydown',onKey)}
  },[location.key])
  useLayoutEffect(()=>{
    if(state.status==='loading')return
    const frame=requestAnimationFrame(()=>{
      const saved=discoveryPosition(location.key)
      if(restoring.current&&saved)restoreCatalog(root.current,saved,true)
      restoring.current=false
      if(pending.current?.query===location.search){const focus=pending.current.focus;pending.current=null;target.current?.scrollIntoView({block:'start',behavior:'instant'});if(focus)target.current?.focus({preventScroll:true})}
    })
    return()=>cancelAnimationFrame(frame)
  },[state.status,location.key,attempt])
  const update=changes=>{
    const next=new URLSearchParams(params)
    for(const [key,value] of Object.entries(changes))if(value===''||value===null)next.delete(key);else next.set(key,String(value))
    next.delete('page');next.delete('snapshot')
    const query=next.toString()?'?'+next.toString():''
    if(query===location.search)return
    pending.current={query,focus:keyboard.current};setParams(next)
  }
  const turn=page=>{
    const next=new URLSearchParams(params);next.set('page',String(page));next.set('snapshot',data.snapshot)
    pending.current={query:'?'+next.toString(),focus:keyboard.current};setParams(next)
  }
  const changeView=view=>update({view,...(view==='week'&&!['','TV','WEB'].includes(opts.type)?{type:''}:{})})
  const reset=()=>{pending.current={query:'',focus:keyboard.current};if(location.search)setParams({});else retry(n=>n+1)}
  const reload=()=>{
    if(params.has('snapshot')||params.has('page')){
      const next=new URLSearchParams(params);next.delete('snapshot');next.delete('page')
      pending.current={query:next.toString()?'?'+next.toString():'',focus:keyboard.current};setParams(next)
    }else{pending.current={query:location.search,focus:keyboard.current};retry(n=>n+1)}
  }
  const origin={pathname:'/season',search:location.search,key:location.key,index:window.history.state?.idx}
  const remember=e=>{
    const work=e.target.closest('[data-work-id]')
    if(work&&e.target.closest('a'))rememberDiscovery(location.key,catalogPosition(layout,work))
  }
  return <main className="season-page" ref={root} data-season-layout={layout} onClickCapture={remember} onPointerDownCapture={()=>{keyboard.current=false}} onKeyDownCapture={()=>{keyboard.current=true}}>
    <SeasonHeader onWeek={()=>changeView('week')} />
    <SeasonControls key={location.key} layout={layout} setLayout={switchLayout} opts={opts} mine={mine} tags={data?.filters.tags || (opts.tag?[opts.tag]:[])} update={update} reset={reset} />
    {opts.view==='week'&&<div className="season-weekdays" aria-label="来源放送星期">{WEEKDAYS.map((day,i)=><button type="button" key={day} aria-pressed={opts.day===i+1} onClick={()=>update({day:i+1})}>{day.replace('星期','周')}{ready&&data.calendar.available_for_selection&&<small>{data.days[i].count} 部</small>}</button>)}</div>}
    <div className="season-results-heading" ref={target} tabIndex={-1} aria-label="本季查找结果"><h2>{opts.view==='season'?`${selection.year} ${SEASON_NAMES[selection.quarter]}选片`:`来源${WEEKDAYS[opts.day-1]}`}</h2><span role={state.status==='loading'?undefined:'status'} aria-live={state.status==='loading'?undefined:'polite'}>{ready?`${data.count} 部 · 第 ${data.page} / ${data.pages} 页`:state.status==='loading'?'—':'资料未能读取'}</span><button className="season-back-controls" type="button" onClick={()=>{root.current.querySelector('.season-controls')?.scrollIntoView({block:'start',behavior:'instant'});root.current.querySelector('.season-year input')?.focus({preventScroll:true})}}>调整筛选 ↑</button></div>
    <section className="season-results-panel" aria-label="选片与放送作品">
    {state.status==='loading'&&<PublicLoading variant="season" label="正在核对选片与放送资料" onRetry={()=>retry(n=>n+1)}>
      <SeasonSkeletons/>
    </PublicLoading>}
    {state.status==='error'&&<DiscoveryFailure error={state.error} retry={reload} reset={reset}/>}
    {state.status==='login'&&<div className="season-empty"><h3>登录后，翻翻自己的这一季。</h3><p>登录会返回当前季度与浏览条件，不会自动加入想看或创建计划。</p><Link to="/login" state={{from:location}}>登录后继续 ↗</Link><button type="button" onClick={()=>update({mine:''})}>浏览全部作品</button></div>}
    {ready&&<>
      <SeasonSources data={data} now={now} />
      {opts.view==='week'&&!data.calendar.available_for_selection&&<div className="season-empty" role="status"><h3>这一季暂没有可用的本周参考表。</h3><p>当前星期表不能用于还原往季或确认下季排期。</p><button type="button" onClick={()=>update({...currentSeason(),view:'week'})}>查看当季星期表</button></div>}
      {data.results.length>0?<DiscoveryJournalProvider items={data.results}><div className={`season-grid${opts.view==='week'?' is-week':''}`}>{data.results.map(item=><SeasonCard item={item} origin={origin} source={data.airing} now={now} key={item.bangumi_id}/>)}</div></DiscoveryJournalProvider>:opts.view==='season'||data.calendar.available_for_selection?<div className="season-empty" role="status"><h3>这一页暂没有匹配作品。</h3><p>{opts.view==='week'?'这个星期暂无符合条件的来源记录，不代表当天一定没有放送。':'可以调整题材或作品类型，也可以去完整目录继续查找。'}</p><Link to="/discover?scope=all">翻翻全部已收录 ↗</Link></div>:null}
      <div className="season-pagination"><button type="button" disabled={data.page<=1} onClick={()=>turn(data.page-1)}>← 上一页</button><span>{data.page} / {data.pages}</span><button type="button" disabled={data.page>=data.pages} onClick={()=>turn(data.page+1)}>下一页 →</button></div>
      {opts.view==='season'&&data.reference_count>0&&<section className="season-reference" aria-labelledby="season-reference-title"><div className="season-reference-heading"><h2 id="season-reference-title">跨季放送参考</h2><button type="button" onClick={()=>changeView('week')}>去星期表继续翻 ↗</button></div><p>首播早于所选季度，近期来源星期表仍有收录；具体分集以卡片中的已公布排程为准。这里预览 {data.reference_results.length} / {data.reference_count} 部。</p><DiscoveryJournalProvider items={data.reference_results}><div className="season-grid">{data.reference_results.map(item=><SeasonCard key={item.bangumi_id} item={item} origin={origin} source={data.airing} now={now} reference/>)}</div></DiscoveryJournalProvider></section>}
    </>}
    </section>
    <BackToTop theme="memphis"/>
  </main>
}
