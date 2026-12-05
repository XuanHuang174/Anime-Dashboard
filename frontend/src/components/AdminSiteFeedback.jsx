import {useEffect,useMemo,useState,useSyncExternalStore} from 'react'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'
import {createExplicitOperation} from '../utils/explicitOperation.js'
import {FEEDBACK_STATUSES} from '../utils/siteFeedback.js'
import {FeedbackList} from '../pages/SiteFeedback.jsx'
import CurationDialog from './CurationDialog.jsx'
import './WatchPlans.css'
import './Curations.css'

export default function AdminSiteFeedback(){const[row,setRow]=useState(null),[refresh,setRefresh]=useState(0);return <section className="admin-feedback-panel"><h2>反馈处理</h2><FeedbackList staff refreshKey={refresh} onSelect={setRow}/>{row&&<Review key={row.receipt} row={row} onClose={()=>setRow(null)} onDone={()=>{setRow(null);setRefresh(v=>v+1)}}/>}</section>}
function Review({row,onClose,onDone}){
  const[form,setForm]=useState({status:row.status,public_reply:row.public_reply,staff_note:row.staff_note})
  const engine=useMemo(()=>createExplicitOperation({client:api,url:`staff/site-feedback/${row.receipt}/`,getSession:seriesSession,initial:{},method:'patch',validate:d=>{if(d?.version!=='site-feedback.e3.v1'||d.item?.receipt!==row.receipt)throw Error('回执不一致')}}),[row.receipt])
  const s=useSyncExternalStore(engine.subscribe,engine.getSnapshot),busy=s.status==='saving',blocked=busy||Boolean(s.pending)||s.conflict
  useEffect(()=>{engine.activate();return()=>engine.dispose()},[engine])
  const save=async(retry=false)=>{if(await engine.submit({revision:row.revision,...form},retry))onDone()}
  return <CurationDialog title="处理反馈" sticker="FEEDBACK" closeLabel="关闭反馈处理" busy={busy} onClose={onClose}><section className="feedback-sheet"><p className="feedback-description">{row.description}</p><p>联系邮箱：{row.contact||'未提供'}</p>{Object.keys(row.diagnostics||{}).length>0&&<p>诊断：{row.diagnostics.module} · {row.diagnostics.version} · {row.diagnostics.viewport?.join(' × ')}</p>}
    {s.error&&<div className="feedback-error" role="alert"><p>{s.error}</p>{s.pending&&<button type="button" onClick={()=>save(true)}>重试原反馈处理</button>}{s.conflict&&<button type="button" onClick={onDone}>取消并刷新队列</button>}</div>}
    <fieldset disabled={blocked}><label>处理状态<select aria-label="管理员反馈处理状态" value={form.status} onChange={e=>setForm({...form,status:e.target.value})}>{Object.entries(FEEDBACK_STATUSES).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label><label>给提交者的回复<textarea aria-label="给提交者的回复" maxLength={1000} value={form.public_reply} onChange={e=>setForm({...form,public_reply:e.target.value})}/></label><label>内部备注（提交者不可见）<textarea aria-label="反馈内部备注" maxLength={1000} value={form.staff_note} onChange={e=>setForm({...form,staff_note:e.target.value})}/></label></fieldset><button type="button" disabled={blocked} onClick={()=>save()}>保存反馈处理</button></section></CurationDialog>
}
