import DisclosureSummary from './DisclosureSummary.jsx'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import api from '../api/api.js'
import useSeriesSession, { seriesSession } from '../hooks/useSeriesSession.js'
import { calendarFeedURL, CALENDAR_API, createCalendarController } from '../utils/planCalendar.js'
import { planDateLabel } from '../utils/watchPlans.js'
import CurationDialog from './CurationDialog.jsx'
import './Curations.css'
import './PlanCalendarDialog.css'

const scopes = { active:'全部当前计划', high:'仅优先看' }
const states = {none:'尚未开启',revoked:'已撤销',active:'订阅中',paused:'已暂停'}
export default function PlanCalendarDialog({ editable, onClose, onManage, onEnterEdit }) {
  const session = useSeriesSession()
  return <CalendarPanel key={session} {...{editable,onClose,onManage,onEnterEdit}} />
}
function CalendarPanel({ editable,onClose,onManage,onEnterEdit }) {
  const engine=useMemo(()=>createCalendarController({client:api,getSession:seriesSession}),[])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot), d=s.data
  const [consent,setConsent]=useState(false),[confirm,setConfirm]=useState(null),[link,setLink]=useState(''),[message,setMessage]=useState(''),[exporting,setExporting]=useState(false)
  const input=useRef(null), owner=useRef(seriesSession()), live=useRef(true), downloadAbort=useRef(null)
  useEffect(()=>{live.current=true;engine.activate();engine.read();return()=>{live.current=false;downloadAbort.current?.abort();engine.dispose()}},[engine])
  useEffect(()=>{
    if (d?.feed_path) {
      try { setLink(calendarFeedURL(d.feed_path,api.defaults.baseURL,window.location.href)) }
      catch { setMessage('订阅链接地址无法使用，请检查服务配置后重新生成。') }
    }
    if (d?.subscription.state==='revoked') setLink('')
  },[d])
  const busy=s.status==='saving'||exporting, blocked=busy||s.status!=='ready'||Boolean(s.pending)
  const enabled=d&&['active','paused'].includes(d.subscription.state)
  const change=async(action,fields={})=>{
    setMessage(''); if(action==='rotate'||action==='revoke') setLink('')
    if(await engine.submit(action,fields)){setConfirm(null);setConsent(false)}
  }
  const copy=async()=>{
    try { await navigator.clipboard.writeText(link); if(live.current&&seriesSession()===owner.current)setMessage('订阅链接已复制。请在日历应用中选择“通过网址订阅”。') }
    catch { if(live.current&&seriesSession()===owner.current){input.current?.focus();input.current?.select();setMessage('暂时无法自动复制，已选中链接，可手动复制。')} }
  }
  const download=async()=>{
    setExporting(true);setMessage('');downloadAbort.current=new AbortController()
    try {
      const response=await api.get(CALENDAR_API+'download/',{params:{scope:d.preview_scope},responseType:'blob',signal:downloadAbort.current.signal})
      if(!live.current||seriesSession()!==owner.current)return
      if(!response.headers['content-type']?.startsWith('text/calendar'))throw new Error('invalid')
      const href=URL.createObjectURL(response.data), a=document.createElement('a');a.href=href;a.download='my-watch-plans.ics';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000)
      setMessage('文件已下载。导入是本次快照，后续变化需使用订阅链接同步。')
    } catch { if(live.current&&seriesSession()===owner.current)setMessage('下载未完成，请稍后重试。') }
    finally {if(live.current&&seriesSession()===owner.current)setExporting(false)}
  }
  return <CurationDialog portal title="观看计划 · 日历订阅" sticker="MY CALENDAR" closeLabel="关闭日历订阅" className="plan-calendar-dialog" busy={busy} onClose={onClose} closeOnBackdrop={!s.pending} footer={<p>仅同步你主动安排的计划日期。日历应用自行刷新，更新可能延迟；应用内提醒由日历设置决定。</p>}>
    <p className="calendar-intro">把下一部，留在自己的日历里。</p>
    {s.error&&<div role="alert" className="calendar-error"><p>{s.error}</p>{s.pending?<button onClick={()=>engine.submit(null,{},true)}>使用原操作重试</button>:<button onClick={()=>engine.read(d?.preview_scope)}>重新读取设置</button>}</div>}
    {(s.notice||message)&&<p role="status" className="calendar-notice">{message||s.notice}</p>}
    {s.status==='loading'&&<p className="calendar-loading" role="status">◷ 正在整理日历预览…</p>}
    {d&&<>
      <div className="calendar-heading"><strong>{states[d.subscription.state]}</strong>{enabled&&<span>当前订阅：{scopes[d.subscription.scope]}</span>}</div>
      <fieldset disabled={blocked}><legend>预览范围</legend><div className="calendar-scope">{Object.entries(scopes).map(([value,label])=><button key={value} aria-pressed={d.preview_scope===value} onClick={()=>{setConsent(false);setConfirm(null);engine.read(value)}}>{label}</button>)}</div></fieldset>
      <div className="calendar-count"><strong>{d.count} 条可同步</strong><span>{d.selected_count-d.count} 条待补日期 · {d.selected_count} 条所选计划</span></div>
      <p className="calendar-muted">精确到日才生成全天事件；年、月或未定日期保留原样，不推算具体日期。</p>
      <section aria-label="日历事件预览"><h3>即将出现在日历中</h3>{d.results.length?<ul className="calendar-list">{d.results.map(row=><li key={row.record_id}><time dateTime={row.planned_for}>{row.planned_for}</time><span>{row.title}</span><small>全天</small></li>)}</ul>:<p>当前范围还没有精确到日的计划。可以先补日期，再开启订阅。</p>}
        {d.pages>1&&<div className="plan-pagination"><button disabled={blocked||d.page===1} onClick={()=>engine.read(d.preview_scope,d.page-1)}>上一页预览</button><span>{d.page} / {d.pages} 页</span><button disabled={blocked||d.page===d.pages} onClick={()=>engine.read(d.preview_scope,d.page+1)}>下一页预览</button></div>}
      </section>
      {d.missing_dates.length>0&&<details className="calendar-missing"><DisclosureSummary>待补日期 · {d.selected_count-d.count} 条</DisclosureSummary><p>月份 {d.precision_counts.month} · 年份 {d.precision_counts.year} · 未定 {d.precision_counts.undated}{d.precision_counts.invalid>0?` · 待核对 ${d.precision_counts.invalid}`:''}。以下列出前 5 条。</p><ul>{d.missing_dates.map(row=><li key={row.record_id}><span>{row.title}<small>{planDateLabel(row.planned_for)}</small></span><button disabled={busy||Boolean(s.pending)} onClick={()=>{onClose();onManage(row.record_id,editable)}}>{editable?'管理安排':'查看安排'}</button></li>)}</ul></details>}
      <div className="calendar-policy"><p>订阅只包含作品名称、计划日期和返回手账的入口，不含评分、长评和备注。持有专属链接的人可读取这些事件，请妥善保存。</p></div>
      {!editable?<div className="calendar-actions"><p>当前为只读预览，进入编辑模式后可管理订阅。</p><button onClick={()=>{onClose();onEnterEdit()}}>进入编辑管理</button></div>:<div className="calendar-actions">
        {!enabled&&<><label className="calendar-consent"><input type="checkbox" checked={consent} disabled={blocked} onChange={e=>setConsent(e.target.checked)}/><span>我已了解专属链接的访问范围，并主动开启日历订阅</span></label><button className="plan-primary" disabled={blocked||!consent||d.count===0} onClick={()=>change('create',{scope:d.preview_scope,acknowledged:true})}>开启订阅并生成链接</button></>}
        {enabled&&<><div className="plan-actions">{d.subscription.scope!==d.preview_scope&&<button disabled={blocked} onClick={()=>change('scope',{scope:d.preview_scope})}>将订阅改为{scopes[d.preview_scope]}</button>}<button disabled={blocked} onClick={()=>change(d.subscription.state==='paused'?'resume':'pause')}>{d.subscription.state==='paused'?'恢复订阅':'暂停订阅'}</button><button disabled={blocked} onClick={()=>setConfirm('rotate')}>重新生成链接</button><button disabled={blocked} onClick={()=>setConfirm('revoke')}>撤销订阅</button></div>
          {d.subscription.state==='paused'&&<p>暂停期间提供取消标记，原有事件会在日历刷新后移除；恢复后继续同步。</p>}
          {confirm&&<div role="group" aria-label="确认日历订阅操作" className="calendar-confirm"><p>{confirm==='rotate'?'重新生成后旧链接立即失效，需要在日历应用中替换订阅地址。':'撤销后链接立即失效；已经导入或缓存的事件需要在日历应用中手动移除。原观看计划会保留。'}</p><button disabled={blocked} onClick={()=>change(confirm,confirm==='rotate'?{acknowledged:true}:{})}>确认{confirm==='rotate'?'重新生成':'撤销订阅'}</button><button disabled={busy} onClick={()=>setConfirm(null)}>取消操作</button></div>}
          {!link&&<p>专属链接只在生成后显示一次。若未保存，可重新生成；关闭面板后不会再次展示原链接。</p>}
        </>}
      </div>}
      {link&&<div className="calendar-link"><label>本次生成的专属订阅链接<input ref={input} type="text" readOnly value={link} autoComplete="off" spellCheck={false} onFocus={e=>e.target.select()}/></label><button disabled={busy} onClick={copy}>复制订阅链接</button><p>在日历应用里选择“添加订阅日历 / 通过网址”，粘贴此链接。请勿将链接放入公开页面。</p></div>}
      <div className="calendar-export"><button disabled={blocked||!d.count} onClick={download}>{exporting?'正在下载…':'下载一次性 .ics 文件'}</button><small>按当前预览范围导出，不会开启订阅；导入后不会自动同步。</small></div>
    </>}
  </CurationDialog>
}
