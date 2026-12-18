import { useContext, useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import gsap from 'gsap'
import { DiscoveryPoster, RatedPoster } from '../pages/Discover.jsx'
import { distinctOriginalTitle } from '../utils/discovery.js'
import DiscoveryJournalProvider, { DiscoveryJournalAction, useJournalPageState } from './DiscoveryJournal.jsx'
import { RecommendationPlanContext } from './recommendations/RecommendationPlanEntry.jsx'
import './PickDeck.css'

const symbols = [
  <g transform="rotate(-13)">
    <path fill="#fffaf0" d="M0-63 17-19 63-19 27 10 39 54 0 29-39 54-27 10-63-19-17-19Z"/>
    <path d="M-10-8v8M10-8v8M-9 9Q0 21 9 9" fill="none"/>
  </g>,
  <g>
    <path fill="#fffaf0" d="M-50-32 8-54 51-28-5-4Z"/>
    <path fill="#fff" d="M-50-32-5-4V55L-50 27Z"/>
    <path fill="#ff99ae" d="M-5-4 51-28V31L-5 55Z"/>
    <ellipse cy="-29" rx="10" ry="6" stroke="none"/>
    {[[-38,-10],[-18,27],[8,7],[38,-6],[8,34],[38,21],[23,14]].map(([x,y])=>
      <ellipse key={x+':'+y} cx={x} cy={y} rx="5" ry="7" stroke="none"/>)}
  </g>,
  <g transform="rotate(12)">
    <path d="M0 54C-108-22-35-72 0-34C35-72 108-22 0 54Z" fill="#ff676c"/>
    <path d="M-41-14q0-15 14-16" stroke="#fff" strokeWidth="7" fill="none"/>
    <path d="M-8-10v10m18-9v10M-8 10q9 9 16 0" fill="none"/>
  </g>
]

function Back({index}) {
  const sparkle = 'M0-34Q3-4 28 0Q4 4 0 34Q-4 4-28 0Q-4-4 0-34Z'
  return <span className="pick-art" aria-hidden="true">
    <b>0{index+1}</b>
    <svg viewBox="0 0 260 300" fill="currentColor">
      <path transform="translate(83 48) scale(.46)" d={sparkle}/>
      <path transform="translate(181 260) scale(.4)" d={sparkle}/>
      <g stroke="currentColor" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
        <path fill="none" d="M-8 90l14-9 8 16 16-10 8 16 16-10M210 210l16-10 8 16 16-10 8 16 16-10"/>
        <circle cx="128" cy="155" r="79"/>
        <circle cx="132" cy="149" r="79" fill="var(--medal)"/>
        <circle cx="132" cy="149" r="70" fill="none" strokeDasharray="2 6" strokeWidth="1.6"/>
        <g transform="translate(132 150) scale(.9)">{symbols[index]}</g>
        <path fill="#fff" transform="translate(56 196) scale(.71)" d={sparkle}/>
        <path fill="#fff" transform="translate(211 109) scale(.7)" d={sparkle}/>
      </g>
    </svg>
    <b>0{index+1}</b>
  </span>
}

export function PickBacks({loading,choose}) {
  return <div className="pick-grid pick-backs" aria-busy={loading}>
    {symbols.map((_,index)=><button type="button" key={index} disabled={loading}
      aria-label={`翻开整组候选，卡背 ${index+1}`} onClick={()=>choose()}>
      <Back index={index}/>
    </button>)}
  </div>
}

function Candidate({item,slot,mine,origin,tag,winner,pin,pinned,disabled}) {
  const link={to:item.href,state:mine?undefined:{discoveryReturn:origin}}
  const tags=item.tags.slice(0,4)
  if(tag && item.tags.includes(tag) && !tags.includes(tag))tags[3]=tag
  return <article className="pick-card">
    <div className="pick-image">
    <Link className="pick-cover" {...link} aria-label={`查看${item.title}`}>
      {mine ? <DiscoveryPoster item={item}/> :
        <RatedPoster item={item} rating={item.score?item.score.toFixed(1):'暂无评分'}/>}

      {winner && <span className="pick-stamp" aria-hidden="true">今晚就看这部！</span>}
    </Link>
    {pin ? <button className="pick-number pick-pin" type="button" aria-pressed={pinned}
      aria-label={`保留第 ${slot} 部《${item.title}》`} disabled={disabled} onClick={()=>pin(slot)}>
      0{slot}<i className="fa-solid fa-thumbtack" aria-hidden="true"/><span>{pinned?'已保留':'保留'}</span>
    </button> : <span className="pick-number" data-pinned={pinned}>0{slot}{pinned&&<><i className="fa-solid fa-thumbtack" aria-hidden="true"/> 已保留</>}</span>}
    </div>
    <div className="pick-card-copy">
      <p className="pick-meta">{item.release||item.season||item.year||'日期待补'} · {item.type||'形式待确认'}</p>
      <h3><Link {...link}>{item.title}</Link></h3>
      {distinctOriginalTitle(item) && <p className="pick-original">{item.original}</p>}
      <p className="pick-tags">{tags.length?tags.map((t,i)=><span key={i}>{i>0?' / ':''}{t===tag?<strong>{t}</strong>:t}</span>):'题材待补'}</p>
      {!mine && <p className="pick-votes">Bangumi · {item.rating_count==null?'评分人数待补':item.rating_count.toLocaleString()+' 人评分'}
        {item.rating_count!=null && item.rating_count<100 && item.score>0 && ' · 样本较少'}</p>}
    </div>
    <div className="pick-actions">
      <Link {...link}>{mine?'查看手账':'查看资料'} ↗</Link>
      {mine?<Link className="pick-arrange" to={`/dashboard?arrange=${item.record_id}`}>管理观看安排 ↗</Link>:
        <DiscoveryJournalAction item={item} secondary compact/>}
    </div>
  </article>
}

function PlanAction({item,mine}) {
  const location=useLocation()
  const plans=useContext(RecommendationPlanContext)
  const journal=useJournalPageState()
  if(mine)return <Link to={`/dashboard?arrange=${item.record_id}`}>安排观看 ↗</Link>
  if(!plans)return <Link to="/login" state={{from:location}}>登录安排 ↗</Link>
  const row=journal?.rows?.[item.bangumi_id]
  return <button type="button" disabled={!row} onClick={()=>plans.open({
    bangumiId:item.bangumi_id,title:item.title,watchStatus:row.watch_status
  })}>{journal?.status==='error'?'手账暂不可用':'安排观看'}</button>
}

export function PickResults({data,origin,reveal,swapping,swapError,retry,append,round,move,pin,scope,decide,changed}) {
  const deck=useRef(null), initial=useRef({group:data.group,reveal})
  const busy=!!swapping
  const disabled=changed||busy
  const mine=data.source==='mine'
  const {chosen,pins,onlyPinned}=round.entries[round.index]
  const size=onlyPinned?pins.length:data.results.length
  const all=pins.length===3
  const decisionRange=onlyPinned?(size===1?'已确认保留作品':`从保留的 ${size} 部中选出`):`从本组全部 ${size} 部中选出`
  const nextLabel=!data.next?'已到末组':!pins.length?'换一组':
    data.remaining<3-pins.length?'查看最后 1 部':pins.length===1?'换另外两部':'换另外一部'
  const winner=data.results[chosen]
  const forward=round.index<round.entries.length-1
  const canAppend=forward&&pins.length>0&&!all&&round.seen<data.count
  const decisionFocus=useRef(false)
  const actionBar=useRef(null)
  function decideNow(cancel){
    decisionFocus.current=true
    decide(cancel)
  }
  useLayoutEffect(()=>{
    if(!decisionFocus.current)return
    decisionFocus.current=false
    actionBar.current.querySelector('.pick-decide')?.focus({preventScroll:true})
    if(!winner)return
    const slot=deck.current.children[chosen]
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
    const box=slot.getBoundingClientRect()
    if(box.top<100 || box.bottom>actionBar.current.getBoundingClientRect().top){
      slot.scrollIntoView({block:'center',behavior:reduced?'instant':'smooth'})
    }
    if(reduced)return
    const animation=gsap.from(slot.querySelector('.pick-stamp'),{
      scale:1.65,opacity:0,rotation:-25,duration:.42,ease:'back.out(2)',clearProps:'transform,opacity'
    })
    return ()=>animation.kill()
  },[chosen,winner])
  useLayoutEffect(()=>{
    const partial=data.group!==initial.current.group
    if((!partial&&!initial.current.reveal)||matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const kept=partial?round.entries[round.index].pins:[]
    const targets=[...deck.current.children].filter(el=>!kept.includes(Number(el.dataset.slot)))
    const motion=gsap.matchMedia()
    motion.add('(prefers-reduced-motion: no-preference)',()=>{
      const timeline=gsap.timeline()
      targets.forEach((slot,i)=>{
        const back=slot.querySelector('.pick-art')
        const face=slot.querySelector('.pick-card')
        timeline.fromTo(back,{display:'grid',rotationY:0,transformPerspective:950},
          {rotationY:90,duration:.17,ease:'power2.in',display:'none'},i*.065)
          .fromTo(face,{rotationY:-90,transformPerspective:950,opacity:0},
            {rotationY:0,opacity:1,duration:.27,ease:'power2.out',clearProps:'transform,opacity'},i*.065+.17)
      })
    })
    return ()=>motion.revert()
    // Changes to pins or decision scope on this group must never restart the reveal.
  },[data])
  const cards=<>
    {round.slots&&!winner && <div className="pick-guide" role="status">
      {busy?'正在更换未保留的作品…':forward?
        round.seen===data.count?'正在回看 · 本轮已全部浏览':all?'已保留三部 · 取消一部可继续选片':
        pins.length?'正在回看 · 继续选片会追加新组，已有组别不变':'正在回看 · 点图钉可带着这部继续选片':pins.length?
        all?'三部都已保留，取消保留后可换组':`已保留 ${pins.length} 部 · ${data.next?'换组时留在原位':'已到末组'}`:'点编号图钉保留作品，仅本轮有效'}
    </div>}
    <div className="pick-grid pick-cards" ref={deck} aria-busy={busy} inert={busy} data-decided={!!winner}>
    {data.results.map((item,index)=>{
      const slot=data.slots?.[index]??index+1
      return <div key={item.key} role="group" tabIndex={-1} aria-label={`候选 ${slot} · ${item.title}`} data-slot={slot} data-kept={pins.includes(slot)} data-changing={busy&&!pins.includes(slot)} style={{'--slot':slot}} className="pick-slot" data-winner={chosen===index}>
      <Back index={slot-1}/>
      <Candidate {...{item,slot,mine,origin}} pin={round.slots&&!winner?pin:null} pinned={pins.includes(slot)} disabled={changed} tag={data.conditions.tag} winner={chosen===index}/>
    </div>})}
    </div>
    <div className="pick-turn" ref={actionBar} role="group" aria-label="选片操作">
      {swapError&&<div className="pick-turn-hint" role="alert">{swapError}
        <button className="pick-retry" type="button" disabled={disabled} onClick={retry}>重试换组</button>
      </div>}
      {winner ? <>
        <div className="pick-verdict" role="status">{pins.length>0&&<small>{decisionRange}</small>}今晚就看《{winner.title}》</div>
        <button type="button" className={size===1?'pick-decide':''} onClick={()=>decideNow(true)}>返回候选</button>
        <Link to={winner.href} state={mine?undefined:{discoveryReturn:origin}}>{mine?'查看手账':'查看资料'} ↗</Link>
        <PlanAction item={winner} mine={mine}/>
        {size>1 && <button type="button" className="pick-decide" disabled={disabled} onClick={()=>decideNow(false)}>重新决定</button>}
      </> : <>
        {canAppend && <button className="pick-append" type="button" disabled={disabled} onClick={append}>
          从这组继续 · 换 {Math.min(3-pins.length,data.count-round.seen)} 部
        </button>}
        {pins.length>0 && <div className="pick-scope" role="group" aria-label="决定范围">
          <strong>已保留 {pins.length} 部</strong>
          {pins.length<data.results.length && <label><input type="checkbox" checked={onlyPinned} disabled={disabled}
            onChange={event=>scope(event.target.checked)}/>只从保留中选</label>}
          {(!all||forward) && <button disabled={disabled} type="button" onClick={()=>pin(null)}>全部取消</button>}
        </div>}
        <button type="button" disabled={disabled||!round.index} onClick={()=>move(-1)}>← 上一组</button>
        <button type="button" className="pick-decide" disabled={disabled} onClick={()=>decideNow(false)}>
          <i className="fa-solid fa-dice" aria-hidden="true"/>{size===1?(onlyPinned?'就看保留这部':'就看这部'):onlyPinned?'保留中选一部':'帮我定一部'}
        </button>
        {all&&!forward?<button type="button" disabled={disabled} onClick={()=>pin(null)}>取消全部保留</button>:
        <button type="button" disabled={disabled||!data.next} onClick={()=>move(1)}>{forward?'下一组':nextLabel}{data.next && <span aria-hidden="true"> →</span>}</button>}
      </>}
      {changed && <span className="pick-turn-hint">条件已改，请先应用或撤销</span>}
    </div>
  </>
  return mine?cards:<DiscoveryJournalProvider items={data.results}>{cards}</DiscoveryJournalProvider>
}
