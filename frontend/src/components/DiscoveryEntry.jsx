import {useEffect,useId,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {Link} from 'react-router-dom'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'
import {createExplicitOperation} from '../utils/explicitOperation.js'
import {ENTRY_STATES,entryCommand,validateEntry} from '../utils/discoveryEntry.js'
import CurationDialog from './CurationDialog.jsx'
import './WatchPlans.css'
import './Curations.css'
import './DiscoveryEntry.css'

export function DiscoveryEntryForm({item,choice,onClose,onSaved,onBusy}){
  const engine=useMemo(()=>createExplicitOperation({client:api,url:`discovery/${item.bangumi_id}/entry/`,getSession:seriesSession,validate:(d,owner)=>validateEntry(d,owner,item.bangumi_id)}),[item.bangumi_id])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot)
  const [form,setForm]=useState(null),[error,setError]=useState('')
  const busy=s.status==='saving',blocked=busy||s.status==='loading'||Boolean(s.pending)||s.conflict
  useEffect(()=>{engine.activate();engine.read();return()=>engine.dispose()},[engine])
  useEffect(()=>{if(s.data){const r=s.data.record;setForm({status:choice||r?.watch_status||'plan',watched:r?String(r.watched_eps):'',total:r?.total_eps?String(r.total_eps):'',score:r?.personal_score||''})}},[s.data])
  useEffect(()=>{if(choice)setForm(current=>current?{...current,status:choice}:current)},[choice])
  useEffect(()=>{onBusy?.(busy);return()=>onBusy?.(false)},[busy,onBusy])
  const save=async(retry=false)=>{
    setError('');let body
    try{if(!retry)body=entryCommand(s.data,form)}catch(problem){setError(problem.message);return}
    const result=await engine.submit(body,retry)
    if(result)onSaved(result)
  }
  return <section className="watch-plans discovery-entry-form" aria-label={`记录${item.title}到手账`}>
    <h3>{item.title}</h3><p>记录当前状态，观看日期保持未记录；已有评分、长评和其他资料会保留，除非你在下方主动修改评分。</p>
    {s.status==='loading'&&<p role="status">正在核对本人手账…</p>}
    {(s.error||error)&&<div role="alert" className="entry-error"><p>{error||s.error}</p>{s.pending?<button type="button" onClick={()=>save(true)}>重试原收录操作</button>:s.status==='error'&&<button type="button" onClick={()=>engine.read()}>重新读取手账状态</button>}</div>}
    {form&&<form onSubmit={e=>{e.preventDefault();save()}}><fieldset disabled={blocked}><legend>观看状态</legend><div className="entry-state-options">{Object.entries(ENTRY_STATES).map(([value,label])=><button type="button" key={value} aria-pressed={form.status===value} onClick={()=>setForm({...form,status:value})}>{label}</button>)}</div><div className="entry-fields">
      <label>已看集数（可选）<input inputMode="numeric" value={form.watched} onChange={e=>setForm({...form,watched:e.target.value})} placeholder="未记录" maxLength={5}/></label>
      <label>总集数（可选）<input inputMode="numeric" value={form.total} onChange={e=>setForm({...form,total:e.target.value})} placeholder="未知" maxLength={5}/></label>
      <label>个人评分（可选）<input inputMode="decimal" value={form.score} onChange={e=>setForm({...form,score:e.target.value})} placeholder="暂不评分" maxLength={4}/></label>
    </div></fieldset><p className="entry-date-note">不推算总集数，不自动填写开始／完成日期，也不自动创建观看计划。清空评分表示暂不评分。</p><div className="plan-actions"><button type="submit" className="plan-primary" disabled={blocked}>{busy?'正在保存…':`确认记为${ENTRY_STATES[form.status]}`}</button><button type="button" disabled={busy} onClick={onClose}>取消收录调整</button></div></form>}
  </section>
}

export function DiscoveryEntryDialog({item,choice,onClose,onSaved}){
  const [busy,setBusy]=useState(false)
  return <CurationDialog title="记入我的手账" sticker="MY JOURNAL" className="discovery-entry-dialog" closeLabel="关闭收录面板" busy={busy} drawer onClose={onClose}><DiscoveryEntryForm {...{item,choice,onClose,onSaved}} onBusy={setBusy}/></CurationDialog>
}

export function JournalStatusMenu({status,recordId,onChoose}){
  const ref=useRef(null),id=useId(),[open,setOpen]=useState(false)
  const position=()=>{const node=ref.current,trigger=document.getElementById(id+'-trigger');if(!node||!trigger)return;if(matchMedia('(max-width:640px)').matches){Object.assign(node.style,{left:'8px',right:'8px',bottom:'8px',top:'auto',width:'auto'});return}Object.assign(node.style,{right:'auto',bottom:'auto',width:'216px'});const r=trigger.getBoundingClientRect(),height=node.getBoundingClientRect().height;node.style.left=`${Math.max(8,Math.min(innerWidth-224,r.right-216))}px`;node.style.top=`${Math.max(8,r.bottom+height+8<innerHeight?r.bottom+7:r.top-height-7)}px`}
  useEffect(()=>{if(!open)return;window.addEventListener('resize',position);window.addEventListener('scroll',position,true);return()=>{window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true)}},[open])
  return <><button id={id+'-trigger'} type="button" className={`discovery-entry-trigger${recordId?' is-owned':''}`} aria-expanded={open} aria-controls={id} onClick={()=>{if(ref.current.matches(':popover-open'))ref.current.hidePopover();else{ref.current.showPopover();position()}}}>{recordId?`✓ ${ENTRY_STATES[status]||'已记下'}`:'＋ 记入手账'} <span aria-hidden="true">▾</span></button>
    <div id={id} ref={ref} popover="auto" className="discovery-status-popover" aria-label="选择手账观看状态" onToggle={e=>{setOpen(e.newState==='open');if(e.newState==='open')position()}}>{recordId&&<Link to={`/dashboard?record=${recordId}`}>查看我的手账 ↗</Link>}{Object.entries(ENTRY_STATES).map(([value,label])=><button key={value} type="button" aria-pressed={status===value} onClick={()=>{ref.current.hidePopover();onChoose(value)}}>{label}{status===value?' · 当前':''}</button>)}</div></>
}
