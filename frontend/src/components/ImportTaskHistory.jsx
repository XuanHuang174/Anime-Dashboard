import {useRef,useState} from 'react'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'

export default function ImportTaskHistory({engine,state,disabled}) {
  const [privateValues,setPrivateValues]=useState(false),[downloading,setDownloading]=useState(false),[error,setError]=useState(''),[undo,setUndo]=useState(null)
  const listRef=useRef(null)
  const tasks=state.tasks,operations=state.data?.operations||[]
  async function download(){
    if(!state.plan||downloading)return
    const owner=seriesSession();setDownloading(true);setError('')
    try{const response=await api.get(`import-plans/${state.plan.id}/report/`,{params:{include_private:String(privateValues)},responseType:'blob'});if(owner!==seriesSession())return
      const url=URL.createObjectURL(response.data),link=document.createElement('a');link.href=url;link.download=`bangumi-import-${state.plan.id}.json`;link.click();URL.revokeObjectURL(url)
    }catch{if(owner===seriesSession())setError('报告下载失败；可取消私人字段值后重试。')}finally{if(owner===seriesSession())setDownloading(false)}
  }
  return <div className="import-history">
    <details ref={listRef} onToggle={e=>{if(e.currentTarget.open&&!tasks&&!disabled)engine.tasks()}}><summary>最近 30 天的本人导入任务</summary><button type="button" disabled={disabled} onClick={()=>engine.tasks()}>刷新任务列表</button>{tasks&&<>
      <ul>{tasks.results.map(task=><li key={task.id}><div><strong>{task.uid}</strong><small>{new Date(task.created_at).toLocaleString('zh-CN')} · 已读 {task.cursor}/{task.total} · 已应用 {task.applied}{task.paused?' · 已暂停':''}{task.has_pending?' · 应用待核对':''}{task.has_draft?' · 有草稿':''}</small></div><button type="button" disabled={disabled||state.pending||state.undoPending} onClick={async()=>{setUndo(null);await engine.load(task.id);if(engine.getSnapshot().plan?.id===task.id)listRef.current.open=false}}>{task.id===state.plan?.id?'重新打开本任务':'打开任务'}</button></li>)}</ul>
      {!tasks.results.length&&<p>尚无导入任务。</p>}<div className="import-actions"><button type="button" disabled={disabled||tasks.page<=1} onClick={()=>engine.tasks(tasks.page-1)}>上一页任务</button><span>{tasks.page} / {Math.max(1,Math.ceil(tasks.count/10))}</span><button type="button" disabled={disabled||tasks.page*10>=tasks.count} onClick={()=>engine.tasks(tasks.page+1)}>下一页任务</button></div>
    </>}</details>
    {state.plan&&<details><summary>下载本次导入结果</summary><div className="import-report"><label><input type="checkbox" checked={privateValues} disabled={downloading} onChange={e=>setPrivateValues(e.target.checked)}/><span>下载时包含私人字段前后值（默认不包含）</span></label><button type="button" disabled={disabled||downloading} onClick={download}>下载导入结果</button>{error&&<p role="alert" className="import-error">{error}</p>}</div></details>}
    {operations.length>0&&<details><summary>最近 {operations.length} 个应用批次与条件撤销</summary><p>七天内仅撤销仍符合条件的作品。后续编辑、身份、历程、计划、片单或基线变化时跳过；新增作品仅在没有后续使用且未公开时移除，保留共享作品资料。</p><ul>{operations.map(op=><li key={op.operation_id}><div><strong>{new Date(op.created_at).toLocaleString('zh-CN')}</strong><small>本批 {op.receipt.results.length} 部 · {op.undo_receipt?'已核对撤销结果':`可撤销至 ${new Date(op.undo_until).toLocaleString('zh-CN')}`}</small>{op.undo_receipt&&<p>已处理 {op.undo_receipt.results.filter(r=>r.status!=='skipped').length} 部，保留后续修改 {op.undo_receipt.results.filter(r=>r.status==='skipped').length} 部。</p>}</div><button type="button" disabled={disabled||!op.can_undo} onClick={()=>setUndo(op.operation_id)}>条件撤销本批</button></li>)}</ul></details>}
    {undo&&<div className="import-confirm" role="group" aria-label="条件撤销确认"><p>撤销将恢复本批仍符合条件的字段，并移除未使用的新增私人记录；不覆盖后续修改。观看进度撤销保留历程证据，不倒退版本。</p><div className="import-actions"><button type="button" className="import-primary" disabled={disabled} onClick={()=>{engine.undo(undo);setUndo(null)}}>确认条件撤销</button><button type="button" onClick={()=>setUndo(null)}>取消</button></div></div>}
    {state.undoPending&&<button type="button" disabled={!!state.busy} onClick={()=>engine.undo(state.undoPending.operation_id)}>重试原撤销并核对结果</button>}
  </div>
}
