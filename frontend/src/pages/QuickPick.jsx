import { useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore } from 'react'
import { Link,useLocation } from 'react-router-dom'
import api from '../api/api.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import {usePublicSession} from '../hooks/usePublicReturn.js'
import {createPickController,pickIntent} from '../utils/quickPick.js'
import QuickPickControls from '../components/QuickPickControls.jsx'
import PublicLoading from '../components/PublicLoading.jsx'
import DiscoveryJournalProvider,{DiscoveryJournalAction} from '../components/DiscoveryJournal.jsx'
import {DiscoveryPoster,DiscoveryRating} from './Discover.jsx'
import '../styles/discovery.css'
import '../styles/discovery-b2.css'
import '../styles/quick-pick.css'

export default function QuickPick(){const session=useSeriesSession();return <PickWorkspace key={session} session={session}/>}
function PickWorkspace({session}){
  const location=useLocation(),login=usePublicSession(),saved=useRef(pickIntent(location.key,session))
  const [source,setSource]=useState(saved.current?.source||'public'),[tag,setTag]=useState(saved.current?.conditions.tag||''),[type,setType]=useState(saved.current?.conditions.type||'')
  const [optionsFailed,setOptionsFailed]=useState(false),[attempt,retry]=useState(0)
  const [filters,setFilters]=useState({tags:[],types:['TV','WEB','OVA','剧场版']})
  const root=useRef(null),result=useRef(null),restore=useRef(saved.current?.y||0),scrollRequested=useRef(false)
  const engine=useMemo(()=>createPickController({client:api,getSession:seriesSession,onIntent:value=>pickIntent(location.key,session,{...value,y:window.scrollY})}),[location.key,session])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot),d=s.data,loading=s.status==='loading'
  useEffect(()=>{engine.activate();if(saved.current)engine.read(saved.current.source,saved.current.conditions,saved.current.cursor);return()=>engine.dispose()},[engine])
  useEffect(()=>{
    // Reuse the public vocabulary without loading any selection or private data.
    const abort=new AbortController()
    setOptionsFailed(false)
    api.get('quick-pick/options/',{optionalAuth:true,connectionRetry:false,signal:abort.signal}).then(({data})=>{
      const tags=data.filters?.tags
      if(!Array.isArray(tags)||!tags.length||!tags.every(t=>typeof t==='string'))throw Error('题材不可用')
      if(!abort.signal.aborted)setFilters(previous=>({...previous,tags}))
    }).catch(()=>{if(!abort.signal.aborted)setOptionsFailed(true)})
    return()=>abort.abort()
  },[attempt])
  useEffect(()=>{if(d)setFilters(d.filters)},[d])
  useEffect(()=>{
    const save=()=>{const old=pickIntent(location.key,session);if(old)pickIntent(location.key,session,{...old,y:window.scrollY})}
    window.addEventListener('scroll',save,{passive:true});return()=>window.removeEventListener('scroll',save)
  },[location.key,session])
  useEffect(()=>{if(d&&restore.current){window.scrollTo({top:restore.current,behavior:'instant'});restore.current=0}},[d])
  useLayoutEffect(()=>{
    if(s.status!=='ready'||!scrollRequested.current||!result.current)return
    scrollRequested.current=false
    result.current.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
    result.current.focus({preventScroll:true})
  },[d,s.status])
  const choose=async(cursor='')=>{
    scrollRequested.current=true;restore.current=0
    const ok=await engine.read(source,{tag,type},cursor)
    if(!ok)scrollRequested.current=false
  }
  const changed=d&&(source!==d.source||tag!==d.conditions.tag||type!==d.conditions.type)
  const mineAllowed=login.authenticated&&!login.checking&&session!=='anonymous'
  const origin={pathname:'/pick',search:'',key:location.key,index:window.history.state?.idx}
  return <main ref={root} className="discovery-page quick-pick-page">
    <QuickPickControls {...{source,setSource,tag,setTag,type,setType,filters,mineAllowed,loading,changed,choose,optionsFailed}}
      checking={login.checking} applied={d} retryOptions={()=>retry(n=>n+1)}/>
    {s.error&&<div className="pick-error" role="alert"><p>{s.error}</p><button type="button" onClick={()=>s.conflict?choose():engine.retry()}>{s.conflict?'按当前条件重新选片':'重试本次选片'}</button></div>}
    {loading&&<PublicLoading variant="rows" label="正在挑选这次的三部候选" onRetry={()=>engine.retry()}/>}
    <section aria-labelledby="pick-result-title"><div className="pick-result-heading"><h2 id="pick-result-title" ref={result} tabIndex={-1}>{d?'这次可以考虑':'今天看什么？'}</h2>{d&&<span>{d.count} 部匹配 · 本次已浏览 {d.seen} 部</span>}{d&&d.next&&<button type="button" disabled={loading||changed} onClick={()=>choose(d.next)}>换一组</button>}</div>
      {s.status==='idle'&&<p className="pick-empty">{source==='mine'?'从你的想看中挑选，未确认形式的作品仅在「不限形式」中出现。':'不选条件，也可以直接开始。'}</p>}
      {d&&!d.count&&<div className="pick-empty"><h3>这次没有匹配的作品</h3><p>可以主动减少题材或形式条件；这里不会自动放宽范围。</p><button type="button" onClick={()=>{setTag('');setType('')}}>清空题材与形式</button></div>}
      {d&&d.results.length>0&&<DiscoveryJournalProvider items={d.source==='public'?d.results:[]}><div className="pick-cards">{d.results.map(item=><article key={item.key} className="pick-card">
        <Link to={item.href} state={d.source==='public'?{discoveryReturn:origin}:undefined} className="pick-cover" aria-label={`查看${item.title}`}><DiscoveryPoster item={item}/></Link>
        <div className="pick-card-copy"><p className="pick-meta">{item.season||'日期待补'} · {item.type||'形式待确认'}</p><h3><Link to={item.href} state={d.source==='public'?{discoveryReturn:origin}:undefined}>{item.title}</Link></h3><p className="pick-reason">{d.source==='mine'?'来自你的想看':'来自公共选片范围'}{d.conditions.tag?` · ${d.conditions.tag}`:''}{d.conditions.type?` · ${d.conditions.type}`:''}</p><p className="pick-tags">{item.tags.slice(0,4).join(' / ')||'题材待补'}</p>
          {d.source==='public'&&<DiscoveryRating item={item}/>}
          <div className="pick-actions"><Link to={item.href} state={d.source==='public'?{discoveryReturn:origin}:undefined}>{d.source==='mine'?'查看手账':'查看资料'} ↗</Link>{d.source==='public'?<DiscoveryJournalAction item={item} secondary compact/>:<Link to={`/dashboard?arrange=${item.record_id}`}>管理观看安排 ↗</Link>}</div>
        </div></article>)}</div></DiscoveryJournalProvider>}
      {d&&d.count>0&&!d.next&&<div className="pick-end"><p>{d.count<=3?'当前范围只有这些作品，已完整展示。':'这一轮已浏览全部匹配作品。'}重新选片会开始新一轮，作品可能再次出现。</p><button type="button" disabled={changed||loading} onClick={()=>choose()}>重新选一轮</button></div>}
    </section>
  </main>
}
