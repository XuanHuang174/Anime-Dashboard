import DisclosureSummary from './DisclosureSummary.jsx'
import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {Link,useLocation} from 'react-router-dom'
import api from '../api/api.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import {AIRING_CALENDAR_API,airingFeedURL,choiceParams,createAiringCalendarController} from '../utils/airingCalendar.js'
import {airingTime,civilDay} from '../utils/airing.js'
import CurationDialog from './CurationDialog.jsx'
import './PlanCalendarDialog.css'

const scopes={watching:'跟随我的在看',active:'跟随在看与想看',selected:'手动选择作品'}
const states={none:'尚未开启',revoked:'已撤销',active:'订阅中',paused:'已暂停'}
export function AiringCalendarButton({work,editable=true}){
  const session=useSeriesSession(),location=useLocation(),[open,setOpen]=useState(false)
  useEffect(()=>setOpen(false),[session])
  if(session==='anonymous')return <Link to="/login" state={{from:location}}>登录订阅新集放送 ↗</Link>
  return <><button type="button" onClick={()=>setOpen(true)}>放送日历订阅</button>{open&&<AiringCalendarDialog key={session} initialWork={work} editable={editable} onClose={()=>setOpen(false)}/>}</>
}
export default function AiringCalendarDialog(props){const session=useSeriesSession();return <Panel key={session} {...props}/>}
function Panel({initialWork,editable=true,onClose}){
  const engine=useMemo(()=>createAiringCalendarController({client:api,getSession:seriesSession}),[])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot),d=s.data
  const [consent,setConsent]=useState(false),[confirm,setConfirm]=useState(''),[link,setLink]=useState(''),[message,setMessage]=useState(''),[search,setSearch]=useState(''),[exporting,setExporting]=useState(false)
  const alive=useRef(true),owner=useRef(seriesSession()),input=useRef(null),downloadAbort=useRef(null)
  useEffect(()=>{alive.current=true;engine.activate();engine.read(initialWork?{scope:'selected',ids:[initialWork],reminder:-1}:undefined);return()=>{alive.current=false;engine.dispose();downloadAbort.current?.abort()}},[engine,initialWork])
  useEffect(()=>{if(d?.feed_path){try{setLink(airingFeedURL(d.feed_path,api.defaults.baseURL,window.location.href))}catch{setMessage('链接地址不可用，请重新生成。')}}if(d?.subscription.state==='revoked')setLink('')},[d])
  const busy=s.status==='saving'||exporting,blocked=busy||s.status!=='ready'||Boolean(s.pending),enabled=d&&['active','paused'].includes(d.subscription.state)
  const read=choice=>{setConsent(false);setConfirm('');engine.read(choice)}
  const change=async(action,fields={})=>{setMessage('');if(['rotate','revoke'].includes(action))setLink('');if(await engine.submit(action,fields)){setConfirm('');setConsent(false)}}
  const copy=async()=>{try{await navigator.clipboard.writeText(link);if(alive.current&&seriesSession()===owner.current)setMessage('链接已复制，请在日历应用中通过网址订阅。')}catch{if(alive.current&&seriesSession()===owner.current){input.current?.focus();input.current?.select();setMessage('已选中链接，可手动复制。')}}}
  const download=async()=>{
    setExporting(true);setMessage('');downloadAbort.current=new AbortController()
    try{const r=await api.get(AIRING_CALENDAR_API+'download/',{params:choiceParams(d.choice),responseType:'blob',signal:downloadAbort.current.signal});if(!alive.current||seriesSession()!==owner.current)return;if(!r.headers['content-type']?.startsWith('text/calendar'))throw new Error('invalid');const href=URL.createObjectURL(r.data),a=document.createElement('a');a.href=href;a.download='my-episode-airing.ics';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);setMessage('已下载本次快照；文件导入后不会自动同步改期。')}
    catch{if(alive.current&&seriesSession()===owner.current)setMessage('下载未完成，请重新核对排程后重试。')}
    finally{if(alive.current&&seriesSession()===owner.current)setExporting(false)}
  }
  const configured=d&&JSON.stringify(d.choice)!==JSON.stringify({scope:d.subscription.scope,ids:d.subscription.ids,reminder:d.subscription.reminder})
  return <CurationDialog portal title="新集放送 · 日历订阅" sticker="EPISODE CALENDAR" closeLabel="关闭放送订阅" className="plan-calendar-dialog airing-calendar-dialog" busy={busy} closeOnBackdrop={!s.pending} onClose={onClose} footer={<p>日历应用决定刷新和提醒是否生效；订阅更新可能延迟。此处不发送邮件，不改变观看状态。</p>}>
    <p>日本电视排程与个人全天计划分别订阅，避免把“开播时间”当作“打算观看的日期”。</p>
    {s.error&&<div role="alert" className="calendar-error"><p>{s.error}</p>{s.pending?<button onClick={()=>engine.submit(null,{},true)}>使用原操作重试</button>:<button onClick={()=>engine.read(d?.choice)}>重新读取预览</button>}</div>}
    {(s.notice||message)&&<p role="status" className="calendar-notice">{message||s.notice}</p>}
    {s.status==='loading'&&<p role="status" className="calendar-loading">◷ 正在核对分集日历…</p>}
    {d&&<>
      <div className="calendar-heading"><strong>{states[d.subscription.state]}</strong>{enabled&&<span>当前订阅：{scopes[d.subscription.scope]}</span>}</div>
      <fieldset disabled={blocked}><legend>预览范围</legend><label>作品范围<select aria-label="放送订阅范围" value={d.choice.scope} onChange={e=>read({...d.choice,scope:e.target.value,ids:[]})}>{Object.entries(scopes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      {d.choice.scope==='selected'&&<><label>搜索可选作品<input aria-label="搜索订阅作品" value={search} onChange={e=>setSearch(e.target.value)} maxLength={100}/></label><div className="airing-calendar-picker" role="group" aria-label="选择订阅作品">{d.candidates.filter(r=>r.title.toLowerCase().includes(search.toLowerCase())).map(r=><label key={r.id}><input type="checkbox" checked={d.choice.ids.includes(r.id)} disabled={blocked||!d.choice.ids.includes(r.id)&&d.choice.ids.length>=200} onChange={e=>read({...d.choice,ids:(e.target.checked?[...d.choice.ids,r.id]:d.choice.ids.filter(i=>i!==r.id)).sort((a,b)=>a-b)})}/><span>{r.title}</span></label>)}</div></>}
      <label>日历提醒<select aria-label="放送日历提醒" value={d.choice.reminder} onChange={e=>read({...d.choice,reminder:Number(e.target.value)})}><option value={-1}>不添加提醒</option><option value={0}>预计放送时</option>{[5,15,30].map(n=><option key={n} value={n}>提前 {n} 分钟</option>)}</select></label></fieldset>
      <div className="calendar-count"><strong>{d.count} 集可同步</strong><span>{d.selected_count} 部所选作品</span></div>
      <p className="calendar-muted">{d.source.status==='fresh'?`来源核对：${civilDay(new Date(d.source.observed_at))} ${airingTime(d.source.observed_at,'Asia/Shanghai')}（北京）` :d.source.status==='missing'?'分集来源尚未发布，暂不能开启新订阅或导出。':'来源较旧，保留上次参考并停用提醒，等待核对。'} 只使用已公布的分集时刻，不按星期推算。</p>
      {d.needs_sync&&<p role="status">订阅需要与最新范围重新核对；可在下方“重新核对订阅”后恢复读取。</p>}
      <section aria-label="放送事件预览"><h3>即将出现在日历中</h3>{d.results.length?<ul className="calendar-list">{d.results.map(r=><li key={`${r.id}:${r.episode}`}><time>{civilDay(new Date(r.start))} {airingTime(r.start,'Asia/Shanghai')}</time><span>{r.title} · 第 {r.episode} 集</span><small>{r.channel}</small></li>)}</ul>:<p>当前范围暂无可确认的未来分集。可切换作品范围或稍后核对。</p>}{d.count>d.results.length&&<p>预览前 20 条，订阅和下载包含全部 {d.count} 条。</p>}<small>时间均为北京时间；日历中会按设备时区显示。不代表国内平台已上线。</small></section>
      <div className="calendar-policy"><p>专属链接可读取所选作品名称、分集、电视时刻与频道，持有链接者均可访问；不包含私人评分、长评和计划备注。跟随范围会随你的观看状态变化；手动选择需在此保存。</p></div>
      {!editable?<p>当前为只读预览，进入手账编辑模式后可管理放送订阅。</p>:<div className="calendar-actions">
        {(!enabled||configured)&&<><label className="calendar-consent"><input type="checkbox" checked={consent} disabled={blocked} onChange={e=>setConsent(e.target.checked)}/><span>我了解链接的访问范围，并确认所选范围与提醒</span></label><button className="airing-save-scope" disabled={blocked||!consent||!enabled&&!d.count} onClick={()=>change(enabled?'configure':'create',{...d.choice,fingerprint:d.fingerprint,acknowledged:true})}>{enabled?'保存订阅范围与提醒':'开启放送订阅并生成链接'}</button></>}
        {enabled&&<><div className="plan-actions airing-manage"><button disabled={blocked} onClick={()=>change(d.subscription.state==='paused'?'resume':'pause')}>{d.subscription.state==='paused'?'恢复放送订阅':'暂停放送订阅'}</button><button disabled={blocked} onClick={()=>change('refresh')}>重新核对订阅</button><button disabled={blocked} onClick={()=>setConfirm('rotate')}>重新生成放送链接</button><button disabled={blocked} onClick={()=>setConfirm('revoke')}>撤销放送订阅</button></div>{confirm&&<div className="calendar-confirm" role="group" aria-label="确认放送订阅操作"><p>{confirm==='rotate'?'旧链接立即失效，请在日历应用中替换网址。':'撤销后旧链接失效；客户端缓存或导入文件需在日历应用中移除。手账与计划保持保留。'}</p><button disabled={blocked} onClick={()=>change(confirm,confirm==='rotate'?{acknowledged:true}:{})}>确认{confirm==='rotate'?'重新生成':'撤销'}</button><button disabled={busy} onClick={()=>setConfirm('')}>取消操作</button></div>}{!link&&<p>链接只在首次生成后显示，未保存可重新生成。暂停提供通用取消标记，恢复沿用事件标识。</p>}</>}
      </div>}
      {link&&<div className="calendar-link"><label>本次生成的放送订阅链接<input ref={input} readOnly value={link} autoComplete="off" spellCheck={false} onFocus={e=>e.target.select()}/></label><button disabled={busy} onClick={copy}>复制放送订阅链接</button><p>在日历应用中选择“通过网址订阅”。来源：Syoboi；Bangumi Data（CC BY 4.0）。</p></div>}
      <div className="calendar-export"><button disabled={blocked||!d.count} onClick={download}>下载分集 .ics 快照</button><small>导入文件为一次性快照；不要与订阅重复导入同一批事件。</small></div>
      <details className="calendar-help"><DisclosureSummary>订阅与提醒说明</DisclosureSummary><p>在 Apple 日历中添加订阅日历，或在 Outlook／Google 日历中选择从网址添加，粘贴 HTTPS 链接。提醒由客户端决定，部分应用不采用订阅中的提醒；请先用一条事件核对设备设置。</p><p>改期保留同一事件，撤销保留至少 30 天取消标记；缺失、冲突或旧来源保留参考，不新增推测事件和提醒。日历应用可能数小时后才刷新；停止使用时应在应用中移除该订阅。</p></details>
    </>}
  </CurationDialog>
}
