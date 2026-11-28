import {useEffect,useMemo,useRef,useSyncExternalStore} from 'react'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'
import {createPosterController} from '../utils/journalPosters.js'

export default function JournalPosterPanel({active,requestIds,onChanged}){
  const changed=useRef(onChanged);changed.current=onChanged
  const engine=useMemo(()=>createPosterController({client:api,getSession:seriesSession,onChanged:()=>changed.current?.()}),[])
  const state=useSyncExternalStore(engine.subscribe,engine.getSnapshot),requestKey=(requestIds||[]).join(',')
  useEffect(()=>{engine.activate();return()=>engine.dispose()},[engine])
  useEffect(()=>{engine.setActive(active);return()=>engine.setActive(false)},[active,engine])
  useEffect(()=>{if(requestKey)engine.enqueue(requestKey.split(','))},[requestKey,engine])
  const counts=state.data?.counts||{},busy=!!state.busy
  return <div className="import-poster-panel">
    <h3><i className="fa-solid fa-image" aria-hidden="true"/> 海报保存与补存</h3>
    <p className="import-muted">将 Bangumi 海报保存到本站媒体存储。已有上传海报和媒体地址保留；关闭窗口后暂停排队，可稍后继续。</p>
    <div className="import-actions"><button type="button" disabled={busy} onClick={()=>engine.check()}>检查已有作品海报</button><button type="button" disabled={busy} onClick={()=>engine.refresh()}>刷新海报进度</button>{state.data?.remaining>0&&<button type="button" disabled={busy} onClick={()=>engine.resume()}>继续补存／重试海报</button>}{state.busy==='running'&&<button type="button" onClick={()=>engine.pause()}>当前海报完成后暂停</button>}</div>
    {state.data&&<p role="status">已保存 {counts.saved||0} 张 · 待处理 {(counts.pending||0)+(counts.processing||0)} 张 · 待重试 {counts.failed||0} 张 · 已跳过 {counts.skipped||0} 张</p>}
    {busy&&<p role="status">{state.busy==='running'?`正在保存海报 ${state.done} / ${state.total}，作品已入账。`:'正在检查海报…'}</p>}
    {state.error&&<p className="import-error" role="alert">{state.error}</p>}{state.notice&&<p className="import-muted" role="status">{state.notice}</p>}
    {state.preview&&<div className="import-confirm" role="group" aria-label="海报补存确认"><p>{state.preview.eligible?`检查到 ${state.preview.eligible} 部作品可补存海报。只处理缺少托管图片的可信来源，不修改其他手账内容。`:'没有需要补存的海报，已有上传图片和媒体地址已跳过。'}</p><div className="import-actions"><button type="button" className="import-primary" disabled={busy||!state.preview.eligible} onClick={()=>engine.repair()}>{state.repairRequest?'重试本次补存确认':`补存 ${state.preview.eligible} 张海报`}</button><button type="button" disabled={busy} onClick={()=>engine.cancel()}>取消</button></div></div>}
    {!!state.data?.jobs.length&&<details><summary>查看待处理与失败海报 · {state.data.remaining} 张</summary><ul>{state.data.jobs.map(job=><li key={job.id}><span>{job.title} · {job.reason||(job.state==='processing'?'正在处理':'等待补存')}{job.retry_after>0?`，约 ${job.retry_after} 秒后可重新检查`:''}</span><button type="button" disabled={busy||job.retry_after>0} onClick={()=>engine.retry(job.id)}>重试这张海报</button></li>)}</ul>{state.data.remaining>20&&<p className="import-muted">这里只展示前 20 张，继续补存会读取全部待处理分页。</p>}</details>}
  </div>
}
