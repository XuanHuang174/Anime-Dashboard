import { useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore } from 'react'
import { Link,useLocation } from 'react-router-dom'
import api from '../api/api.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import {usePublicSession} from '../hooks/usePublicReturn.js'
import {createPickController,pickIntent,SLOT_VERSION} from '../utils/quickPick.js'
import QuickPickControls from '../components/QuickPickControls.jsx'
import PublicLoading from '../components/PublicLoading.jsx'
import { PickBacks, PickResults } from '../components/PickDeck.jsx'
import '../styles/discovery.css'
import '../styles/discovery-b2.css'
import '../styles/quick-pick.css'

const returnLinks='.pick-cover,.pick-card h3 a,.pick-actions>a,.pick-turn a'

export default function QuickPick(){const session=useSeriesSession(),location=useLocation();return <PickWorkspace key={session+location.key} session={session}/>}
function PickWorkspace({session}){
  const location=useLocation(),login=usePublicSession(),saved=useRef(pickIntent(location.key,session))
  const [source,setSource]=useState(saved.current?.source||'public'),[tag,setTag]=useState(saved.current?.conditions.tag||''),[type,setType]=useState(saved.current?.conditions.type||'')
  const slots=useRef(true)
  const [optionsFailed,setOptionsFailed]=useState(false),[attempt,retry]=useState(0)
  const [filters,setFilters]=useState({tags:[],types:['TV','WEB','OVA','剧场版']})
  const root=useRef(null),result=useRef(null),restore=useRef(saved.current?.y||0),scrollRequested=useRef(false)
  const engine=useMemo(()=>createPickController({client:api,getSession:seriesSession,onIntent:value=>pickIntent(location.key,session,{...value,y:window.scrollY})}),[location.key,session])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot),d=s.data,loading=s.status==='loading'
  useEffect(()=>{engine.activate();if(saved.current)engine.read(saved.current.source,saved.current.conditions,saved.current.cursor,saved.current.round);return()=>engine.dispose()},[engine])
  useEffect(()=>{
    // Reuse the public vocabulary without loading any selection or private data.
    const abort=new AbortController()
    setOptionsFailed(false)
    api.get('quick-pick/options/',{optionalAuth:true,connectionRetry:false,signal:abort.signal}).then(({data})=>{
      if(!abort.signal.aborted)slots.current=data.contracts?.includes(SLOT_VERSION)===true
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
  useLayoutEffect(()=>{
    if(!d || !saved.current || scrollRequested.current)return
    const {focus}=saved.current
    saved.current=null
    window.scrollTo({top:restore.current,behavior:'instant'})
    if(focus!=null)root.current.querySelectorAll(returnLinks)[focus]?.focus({preventScroll:true})
    restore.current=0
  },[d])
  const captureLink=e=>{
    const link=e.target.closest('a')
    if(!link||!d)return
    const focus=[...root.current.querySelectorAll(returnLinks)].indexOf(link)
    const old=pickIntent(location.key,session)
    if(old && focus>=0)pickIntent(location.key,session,{...old,focus,y:window.scrollY})
  }
  useLayoutEffect(()=>{
    if(s.status!=='ready'||!scrollRequested.current||!result.current)return
    const partial=scrollRequested.current==='partial'
    scrollRequested.current=false
    if(s.swapError){
      root.current.querySelector('.pick-retry')?.focus({preventScroll:true})
      return
    }
    // A tall mobile deck can put the first new work below the sticky controls.
    const cards=root.current.querySelectorAll('.pick-slot')
    const firstNew=[...cards].find(card=>card.dataset.kept==='false')
    const target=partial&&firstNew&&firstNew!==cards[0]&&matchMedia('(max-width:760px)').matches
      ?firstNew:result.current
    target.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
    target.focus({preventScroll:true})
  },[d,s.status,s.swapError])
  const request=action=>{
    saved.current=null
    restore.current=0
    scrollRequested.current=true
    const pending=action()
    if(!pending)scrollRequested.current=false
    else if(engine.getSnapshot().swapping)scrollRequested.current='partial'
    return pending
  }
  const choose=()=>request(()=>engine.read(source,{tag,type},'',null,slots.current))
  const move=step=>request(()=>engine.move(step))
  const append=()=>request(engine.continueFromHere)
  const retryPick=()=>request(engine.retry)
  const restart=s.conflict || (s.error && (source!==s.failed.source || tag!==s.failed.conditions.tag || type!==s.failed.conditions.type))
  const changed=d&&(source!==d.source||tag!==d.conditions.tag||type!==d.conditions.type)
  const mineAllowed=login.authenticated&&!login.checking&&session!=='anonymous'
  const origin={pathname:'/pick',search:'',key:location.key,index:window.history.state?.idx}
  return <main ref={root} className="discovery-page quick-pick-page" onClickCapture={captureLink}>
    <QuickPickControls {...{source,setSource,tag,setTag,type,setType,filters,mineAllowed,loading,changed,choose,optionsFailed}}
      checking={login.checking} applied={d} retryOptions={()=>retry(n=>n+1)}/>
    {s.error&&<div className="pick-error" role="alert"><p>{s.error}</p>
      {s.expired && source==='mine'?<Link to="/login" state={{from:location}}>重新登录 ↗</Link>:
        <button type="button" onClick={restart?choose:retryPick}>{restart?'按当前条件重新选片':'重试本次选片'}</button>}
    </div>}
    <section aria-labelledby="pick-result-title">
      <div className="pick-result-heading">
        <h2 id="pick-result-title" ref={result} tabIndex={-1}>{d?'这次可以考虑':s.error?'选片暂未完成':'今天看什么？'}</h2>
        {loading&&!d && <PublicLoading variant="pick" label="正在挑选候选作品" onRetry={retryPick}><></></PublicLoading>}
        {s.status==='idle' && <span>{source==='mine'?'从我的想看中挑选':'点击任一卡背，翻开整组'}</span>}
        {d && <span role="status">{[d.source==='mine'?'我的想看':'公共作品',d.conditions.tag,d.conditions.type].filter(Boolean).join(' · ')}　{d.count} 部匹配 · 本次已浏览 {s.round.seen} 部{d.count>0 && (d.group ? ` · 第 ${d.group} 组` : ` · 第 ${Math.ceil(d.seen/3)} / ${Math.ceil(d.count/3)} 组`)}</span>}
      </div>
      {(s.status==='idle'||loading&&!d) && <PickBacks loading={loading} choose={choose}/>}
      {d&&!d.count&&<div className="pick-empty"><h3>这次没有匹配的作品</h3><p>可以主动减少题材或形式条件；这里不会自动放宽范围。</p><button type="button" onClick={()=>{setTag('');setType('')}}>清空题材与形式</button></div>}
      {d?.results.length>0 && <PickResults swapping={s.swapping} swapError={s.swapError} retry={retryPick} append={append} round={s.round} move={move} pin={engine.pin} scope={engine.scope} decide={engine.decide} changed={changed} data={d} origin={origin} reveal={scrollRequested.current}/>}
      {d&&d.count>0&&!d.next&&<div className="pick-end"><p>{d.count<=3?'当前范围只有这些作品，已完整展示。':'这一轮已浏览全部匹配作品。'}重新选片会开始新一轮，作品可能再次出现。</p><button type="button" disabled={changed||loading} onClick={()=>choose()}>重新选一轮</button></div>}
    </section>
  </main>
}
