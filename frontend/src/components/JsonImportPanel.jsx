import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'
import {validJsonPage,importError,FIELD_LABELS,KIND_LABELS} from '../utils/importWorkspace.js'
import {ImportKinds,ImportPager,ImportValue} from './ImportDifference.jsx'
import CreatorFollowRestoreImpact from './CreatorFollowRestoreImpact.jsx'

export default function JsonImportPanel({onChanged,onRestored,onBusy,onDraft,footerTarget}) {
  const [file,setFile]=useState(null),[data,setData]=useState(null),[query,setQuery]=useState({page:1,kind:'all'}),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[ack,setAck]=useState(false),[uncertain,setUncertain]=useState(false)
  const owner=useRef(seriesSession()), sequence=useRef(0), lock=useRef(false), abort=useRef(null), snapshot=useRef(null), fileInput=useRef(null),resultsRef=useRef(null)
  const valid=run=>owner.current===seriesSession()&&sequence.current===run
  useEffect(()=>()=>{sequence.current++;abort.current?.abort()},[])
  useEffect(()=>{onBusy(busy==='restoring');return()=>onBusy(false)},[busy,onBusy])
  useEffect(()=>{onDraft(!!file||uncertain);return()=>onDraft(false)},[file,uncertain,onDraft])
  async function backup(){
    if(busy)return
    const run=++sequence.current;setBusy('export');setError('')
    try{
      const response=await api.get('export/',{responseType:'blob'})
      if(!valid(run))return
      const url=URL.createObjectURL(response.data),link=document.createElement('a')
      link.href=url;link.download=`anime-journal-${new Date().toISOString().slice(0,10)}.json`;link.click();URL.revokeObjectURL(url)
      setNotice('当前手账 JSON 备份已下载。')
    }catch(e){if(valid(run))setError(importError(e))}finally{if(valid(run))setBusy('')}
  }
  async function preview(nextFile=file,page=1,kind='all'){
    if(!nextFile||lock.current)return
    abort.current?.abort();abort.current=new AbortController();const run=++sequence.current
    setBusy('preview');setError('');setData(null)
    const body=new FormData();body.append('file',nextFile)
    try{
      const response=await api.post('import-plans/json-diff/',body,{params:{page,kind},signal:abort.current.signal})
      if(!valid(run))return
      if(!validJsonPage(response.data,{page,kind}))throw new Error('恢复差异不完整，请重新读取文件；尚未恢复。')
      if(snapshot.current&&snapshot.current!==response.data.snapshot){setNotice('文件或当前手账已变化，请重新核对影响后确认。');setAck(false)}
      snapshot.current=response.data.snapshot;setData(response.data);setQuery({page,kind});setUncertain(false)
    }catch(e){if(valid(run)&&e.code!=='ERR_CANCELED')setError(importError(e))}finally{if(valid(run))setBusy('')}
  }
  function select(e){
    const next=e.target.files?.[0];if(!next)return
    if(!next.name.toLowerCase().endsWith('.json')||next.size>5*1024*1024){setError('请选择不超过 5MB 的 .json 手账文件。');e.target.value='';return}
    setFile(next);setAck(false);snapshot.current=null;setNotice('');setUncertain(false);preview(next)
  }
  async function restore(){
    if(!file||!data||!ack||busy||lock.current||uncertain)return
    lock.current=true;const run=++sequence.current;setBusy('restoring');setError('')
    const body=new FormData();body.append('file',file);body.append('confirmation_token',data.restore.token)
    try{
      const response=await api.post('import/?confirm=true',body,{timeout:120000})
      if(!valid(run))return
      if(!Number.isSafeInteger(response.data.imported_count)||response.data.imported_count!==data.restore.incoming_count)throw new Error('恢复回执不完整。')
      setNotice(`已整体恢复 ${response.data.imported_count} 部作品。`);setData(null);setFile(null);setAck(false);snapshot.current=null;if(fileInput.current)fileInput.current.value='';onRestored();onChanged()
    }catch(e){
      if(!valid(run))return
      const unknown=!e.response?.status||e.response.status>=500
      setUncertain(unknown);setData(null);setAck(false)
      setError(unknown?'恢复结果待核对，可能已经完成。请先刷新并检查手账，再重新预览；不会自动重复恢复。':importError(e));if(unknown)onChanged()
    }finally{if(valid(run)){setBusy('');lock.current=false}}
  }
  const goPage=async page=>{await preview(file,page,query.kind);resultsRef.current?.scrollIntoView({block:'start'})}
  return <div className="import-json">
    {footerTarget&&createPortal(data?<><label className="import-ack"><input type="checkbox" checked={ack} disabled={!!busy} onChange={e=>setAck(e.target.checked)}/><span>我已核对恢复影响，同意用此文件整体恢复手账。<small>将移除 {data.restore.removed_count} 部现有作品；文件共 {data.restore.incoming_count} 部。</small></span></label><button type="button" className="import-danger" disabled={!ack||!!busy||uncertain} onClick={restore}>确认整体覆盖恢复</button></>:<span className="import-muted">{busy==='restoring'?'正在整体恢复，请保留此窗口…':busy?'正在核对恢复影响…':'JSON 文件仅保留在本页，刷新后需重新选择。'}</span>,footerTarget)}
    <p className="import-callout">JSON 是整体恢复：文件中没有的作品会移除。与 Bangumi 增量同步分开处理，先核对差异，再明确确认覆盖。</p>
    <div className="import-actions"><button type="button" disabled={!!busy} onClick={backup}>先导出当前 JSON 备份</button></div>
    <label className="import-file">选择手账 JSON<input ref={fileInput} type="file" accept=".json,application/json" disabled={!!busy} onChange={select}/></label>
    {file&&<p className="import-muted">{file.name} · {(file.size/1024).toFixed(1)} KB</p>}
    {!!busy&&<p role="status">{busy==='restoring'?'正在整体恢复，请保留此窗口…':busy==='export'?'正在导出当前手账…':'正在核对完整文件与当前手账，尚未恢复…'}</p>}
    {error&&<p role="alert" className="import-error">{error}</p>}{notice&&<p role="status" className="import-notice">{notice}</p>}
    {file&&!data&&!busy&&<div className="import-actions">{uncertain&&<button type="button" onClick={onChanged}>刷新手账以核对结果</button>}<button type="button" onClick={()=>preview()}>重新读取并预览</button></div>}
    {data&&<>
      <div className="import-impact"><h3>整体恢复影响</h3><p>文件 {data.restore.incoming_count} 部 · 将移除 {data.restore.removed_count} 部现有作品（含 {data.restore.removed_history_events} 条历程事件）</p><p className="import-error">文件中没有的作品将从当前手账移除。</p><details><summary>查看历程、计划、片单与身份影响</summary><p>文件含 {data.restore.rounds_in_file} 个轮次、{data.restore.events_in_file} 条历程；保留旧历程 {data.restore.preserved_history} 部，替换 {data.restore.replaced_history} 部。完整文件可能恢复曾清空的随记，不以导入时间补作观看日期。</p><p>计划：保留 {data.restore.preserved_plans} 部、替换 {data.restore.replaced_plans} 部、清空 {data.restore.cleared_plans} 部、随作品移除 {data.restore.removed_plans} 部。</p><p>评分配置随文件恢复；旧文件未包含时保留当前配置。身份凭据仍按原恢复规则校验。</p>{data.restore.curations&&<><p>片单：{data.restore.curations.mode==='preserve'?`保留现有 ${data.restore.curations.preserved_lists} 张`:`新增 ${data.restore.curations.added_lists} 张、替换 ${data.restore.curations.replaced_lists} 张、移除 ${data.restore.curations.removed_lists} 张`}。</p><p>恢复后 {data.restore.curations.entries} 个条目，其中 {data.restore.curations.unavailable_entries} 个需重新关联；保留条目原顺序与入选理由。</p></>}</details></div>
      <CreatorFollowRestoreImpact impact={data.restore.creator_follows}/>
      <ImportKinds json counts={data.counts} value={query.kind} disabled={!!busy} onChange={kind=>preview(file,1,kind)}/>
      <div ref={resultsRef} className="import-result-start"/><ImportPager label="JSON 差异顶部分页" page={query.page} count={data.count} busy={!!busy} onPage={goPage}/><div className="import-results" aria-busy={!!busy}>{data.items.length?data.items.map((row,i)=><article className="import-item" key={row.file_index??`removed-${row.record_id}-${i}`}><div className="import-item-heading"><h3>{row.title}</h3><span className="import-kind">{KIND_LABELS[row.kind]}</span></div>{row.kind==='removed'&&<p className="import-error">文件中没有此作品，整体恢复时会移除；其历程与计划影响已计入上方摘要。</p>}{row.fields.length>0&&<details><summary>查看字段与历程差异 · {row.fields.filter(f=>f.changed).length} 项</summary><div className="import-fields">{row.fields.map(f=><div className={`import-field${f.changed?' is-changed':''}`} key={f.field}><strong className="import-field-label">{FIELD_LABELS[f.field]||f.field}</strong><div><small>当前手账</small><ImportValue field={f.field} value={f.before}/></div><div><small>恢复后{f.effect==='preserve_if_uniquely_matched'?' · 唯一匹配时保留':f.effect==='clear'?' · 清空':''}</small>{f.effect==='preserve_if_uniquely_matched'?<span>保留当前内容</span>:<ImportValue field={f.field} value={f.after}/>}</div></div>)}</div></details>}</article>):<p className="import-empty">此分类没有作品。</p>}</div>
      <ImportPager page={query.page} count={data.count} busy={!!busy} label="JSON 差异底部分页" onPage={goPage}/>

    </>}
  </div>
}
