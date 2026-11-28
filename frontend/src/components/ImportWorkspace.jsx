import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import api from '../api/api.js'
import {seriesSession} from '../hooks/useSeriesSession.js'
import {createImportController,decisionFor,FIELD_LABELS} from '../utils/importWorkspace.js'
import CurationDialog from './CurationDialog.jsx'
import ImportDifference,{ImportKinds,ImportPager} from './ImportDifference.jsx'
import JsonImportPanel from './JsonImportPanel.jsx'
import ImportTaskHistory from './ImportTaskHistory.jsx'
import './ImportWorkspace.css'

export default function ImportWorkspace({open,initialTab='bangumi',onClose,onChanged,onIdentity,onTags,cleanupDisabled}) {
  const changed=useRef(onChanged),returnToMenu=useRef(true);changed.current=onChanged
  const engine=useMemo(()=>createImportController({client:api,getSession:seriesSession,onChanged:()=>changed.current?.(),durable:true}),[])
  const state=useSyncExternalStore(engine.subscribe,engine.getSnapshot),[tab,setTab]=useState(initialTab),[uid,setUid]=useState(''),[confirm,setConfirm]=useState(false),[reset,setReset]=useState(false),[jsonBusy,setJsonBusy]=useState(false),[jsonDraft,setJsonDraft]=useState(false),confirmRef=useRef(null)
  useEffect(()=>{engine.activate();return()=>engine.dispose()},[engine])
  useEffect(()=>{if(confirm){confirmRef.current?.scrollIntoView({block:'nearest'});confirmRef.current?.focus({preventScroll:true})}},[confirm])
  useEffect(()=>{if(open){returnToMenu.current=true;setTab(initialTab);setConfirm(false);setReset(false)}},[open,initialTab])
  useEffect(()=>{if(open&&!state.tasks&&!state.plan)engine.tasks()},[open])
  useEffect(()=>{if(!state.draftDirty||state.busy||state.pending)return;const timer=setTimeout(()=>engine.saveDraft(),600);return()=>clearTimeout(timer)},[state.choices,state.draftDirty,state.busy,state.pending])
  const choices=Object.values(state.choices),decisions=choices.map(({row,choice})=>decisionFor(row,choice)),writeBusy=['applying','undoing'].includes(state.busy)||jsonBusy,pending=!!state.pending
  useEffect(()=>{
    if(!state.draftDirty&&!pending&&!state.undoPending&&!writeBusy&&!jsonDraft)return
    const warn=e=>{e.preventDefault();e.returnValue=''};window.addEventListener('beforeunload',warn)
    return()=>window.removeEventListener('beforeunload',warn)
  },[state.draftDirty,pending,state.undoPending,writeBusy,jsonDraft])
  const close=async()=>{if(writeBusy)return;if(state.busy==='scanning'){await engine.pause();if(!engine.getSnapshot().plan?.paused)return}else{engine.stop();if(!await engine.saveDraft())return}onClose()}
  const changeTab=async next=>{if(writeBusy||pending||state.undoPending||state.busy||!await engine.saveDraft())return;setTab(next);setConfirm(false);setReset(false)}
  const manage=async action=>{if(writeBusy||pending||state.undoPending||!await engine.saveDraft())return;returnToMenu.current=false;engine.stop();onClose();action?.()}
  const ready=state.plan?.status==='ready'&&!!state.plan?.token&&!state.conflict&&!state.plan?.paused,blocked=!!state.busy||pending||!!state.undoPending
  const pageCandidates=state.data?.items.filter(row=>!row.applied&&!['failed','needs_review'].includes(row.kind)&&!state.choices[row.id])||[]
  return <CurationDialog open={open} returnFocus={()=>returnToMenu.current?[...document.querySelectorAll('.journal-toolbar .journal-dropdown-trigger')].find(el=>el.getClientRects().length&&/菜单|数据管理/.test(el.textContent)):null} title="导入与同步" sticker="IMPORT & SYNC" closeLabel="关闭导入与同步" className="import-workspace" onClose={close} busy={writeBusy}
    footer={<div className="import-footer"><span>{pending?'应用结果待核对，原请求已保存在本人任务中':tab==='bangumi'?`已选 ${choices.length} / 50 部 · ${state.draftSaving?'正在保存草稿':state.draftDirty?'草稿尚未保存':'草稿已保存到本人任务'} · 确认前不写入手账`:'JSON 文件只保留在本页，刷新后需重新选择'}</span><div className="import-actions">
      {tab==='bangumi'&&pending?<><button type="button" className="import-primary" disabled={writeBusy} onClick={()=>engine.apply()}>重试原操作并核对结果</button><button type="button" disabled={writeBusy} onClick={()=>engine.control('resolve',{operation_id:state.pending.operation_id})}>核对结果并解除待确认</button></>:tab==='bangumi'&&<button type="button" className="import-primary" disabled={!ready||blocked||state.draftSaving||!choices.length||choices.length>50||decisions.some(d=>!d)} onClick={()=>setConfirm(true)}>核对本次取舍</button>}
      <button type="button" disabled={writeBusy||state.draftSaving} onClick={close}>关闭</button></div></div>}>
    <nav className="import-tabs" aria-label="导入与整理方式">{[['bangumi','从 Bangumi 导入／同步','fa-cloud-arrow-down'],['json','JSON 整体恢复','fa-file-import'],['tools','资料整理','fa-sliders']].map(([key,label,icon])=><button key={key} type="button" aria-pressed={tab===key} disabled={blocked||jsonBusy||state.draftSaving} onClick={()=>changeTab(key)}><i className={`fa-solid ${icon}`} aria-hidden="true"/> {label}</button>)}</nav>
    <section hidden={tab!=='bangumi'} aria-label="Bangumi 来源核对">
      <p className="import-callout">手动读取公开动画收藏，只同步到本人的私人手账。已有记录默认保留本地；勾选作品、核对字段并确认后才应用，不向 Bangumi 写回。</p>
      <ImportTaskHistory engine={engine} state={state} disabled={!!state.busy||state.draftSaving||pending||!!state.undoPending}/>
      {!state.plan&&<form className="import-source" onSubmit={e=>{e.preventDefault();if(/^[A-Za-z0-9_-]{1,64}$/.test(uid.trim())||state.createRequest)engine.start(uid)}}><label>Bangumi UID<input value={state.createRequest?.uid||uid} onChange={e=>setUid(e.target.value)} disabled={blocked||!!state.createRequest} maxLength={64} required pattern="[A-Za-z0-9_-]{1,64}" autoComplete="off" placeholder="输入用户名或数字 UID"/></label><button type="submit" className="import-primary" disabled={blocked}>{state.createRequest?'重试原读取请求':'读取来源并生成差异'}</button></form>}
      {state.plan&&<div className="import-source-summary"><strong>来源：{state.plan.uid}</strong><span>已读取 {state.plan.cursor} / {state.plan.total} 部 · 已应用 {state.plan.applied} 部</span><span>有效至 {new Date(state.plan.expires_at).toLocaleString('zh-CN')}</span><progress value={state.plan.cursor} max={state.plan.total||1} aria-label="来源读取进度"/>
        {state.plan.status==='invalid'&&<p className="import-error">来源分页已变化，此方案不能应用，请重新读取。</p>}
        {state.plan.status==='ready'&&!state.plan.token&&<p className="import-error">方案已过期，请重新读取来源。</p>}
        <p className="import-muted">来源为读取时的快照。可重新核对本页的最新本地值；来源变更则需重新读取。</p><div className="import-actions">{state.busy==='scanning'&&<button type="button" onClick={()=>engine.pause()}>暂停读取并保存进度</button>}{!blocked&&state.plan.paused&&<button type="button" onClick={()=>engine.control('resume')}>恢复本任务</button>}{state.plan.status==='reading'&&!state.plan.paused&&!state.busy&&<button type="button" onClick={()=>engine.scan()}>继续读取剩余来源</button>}{!blocked&&!state.plan.paused&&<button type="button" onClick={()=>engine.pause()}>暂停任务</button>}{!blocked&&<button type="button" onClick={()=>engine.read()}>重新查看本方案</button>}{!blocked&&state.data?.items.some(row=>!row.applied)&&state.plan.status==='ready'&&!state.plan.paused&&<button type="button" onClick={()=>setReset('refresh')}>重新核对本页</button>}{!blocked&&<button type="button" onClick={()=>setReset(true)}>重新读取来源</button>}</div>
      </div>}
      {state.busy&&<p role="status">{({creating:'正在创建来源方案，尚未写入手账…',scanning:'正在逐项读取来源，尚未写入手账…',reading:'正在读取差异…',applying:'正在应用已确认取舍，请保留此窗口…'})[state.busy]}</p>}
      {state.error&&<p role="alert" className="import-error">{state.error}{pending&&'。可能已经保存，请使用原操作核对，避免重复提交。'}</p>}
      {state.error&&state.draftDirty&&!state.draftSaving&&!pending&&<button type="button" onClick={()=>{engine.discardLocalDraft();onClose()}}>放弃本页未保存取舍并关闭</button>}
      {state.conflict&&<p className="import-error">原取舍保留供核对。先解除待确认，再重新核对本页的最新本地值，或重新读取来源；完成核对前不继续应用。</p>}
      {state.notice&&<p role="status" className="import-notice">{state.notice}</p>}
      {reset&&<div className="import-confirm" role="group" aria-label="重新读取来源确认"><p>{reset==='refresh'?'将清空本任务未应用的取舍，以原来源快照重新比较本页最新本地资料。':'重新读取会清空本次未应用的取舍。已经应用的作品不会撤销。'}</p><div className="import-actions"><button type="button" className="import-primary" disabled={state.draftSaving} onClick={async()=>{if(reset==='refresh'){await engine.control('refresh',{item_ids:state.data.items.filter(row=>!row.applied).map(row=>row.id)})}else{setUid(state.plan.uid);engine.clear();if(await engine.saveDraft())engine.reset()}setReset(false)}}>{reset==='refresh'?'清空取舍并重新核对本页':'清空取舍并重新开始'}</button><button type="button" onClick={()=>setReset(false)}>取消</button></div></div>}
      {state.data&&<>
        <ImportKinds counts={state.data.counts} value={state.kind} disabled={blocked} onChange={kind=>engine.read(1,kind)}/>
        <div className="import-selection"><strong>本次已选 {choices.length} 部</strong><span>跨页保留，单次最多 50 部。仅补空不会把 0 当成空值。</span><button type="button" disabled={blocked||!ready||!pageCandidates.length||choices.length+pageCandidates.length>50} onClick={()=>{pageCandidates.forEach(row=>engine.choose(row,{action:row.kind==='new'?'create':'keep',fields:[],clear_fields:[]}));setConfirm(false)}}>勾选本页可处理作品</button><button type="button" disabled={blocked||!choices.length} onClick={()=>{engine.clear();setConfirm(false)}}>清空取舍</button></div>
        <div className="import-results" aria-busy={!!state.busy}>{state.data.items.length?state.data.items.map(row=><ImportDifference key={row.id} row={row} choice={state.choices[row.id]?.choice} disabled={blocked||!ready||(!state.choices[row.id]&&choices.length>=50)} onChoice={choice=>{setConfirm(false);engine.choose(row,choice)}} onIdentity={recordId=>manage(()=>onIdentity(recordId))}/>):<p className="import-empty">此分类没有作品。</p>}</div>
        <ImportPager page={state.page} count={state.data.count} busy={blocked} onPage={page=>engine.read(page,state.kind)}/>
      </>}
      {confirm&&<div ref={confirmRef} tabIndex={-1} className="import-confirm" role="group" aria-label="确认应用取舍"><h3>确认本次取舍</h3><p>只处理以下 {choices.length} 部作品；未勾选的作品及字段保留。进度变化会记为导入观察，不补写实际观看日期。</p><ul>{choices.map(({row,choice},i)=><li key={row.id}><strong>{row.source.values.chinese_title}</strong>：{choice.action==='create'?'新增并采用完整来源':choice.action==='keep'?'保留本地并确认来源':`${choice.action==='fill-empty'?'仅补空':'采用来源'} · ${choice.fields.map(k=>FIELD_LABELS[k]).join('、')}`}{decisions[i]?.clear_fields?.length>0&&<span className="import-error"> · 明确清空：{decisions[i].clear_fields.map(k=>FIELD_LABELS[k]).join('、')}</span>}</li>)}</ul><div className="import-actions"><button type="button" className="import-primary" disabled={blocked||decisions.some(d=>!d)} onClick={()=>{setConfirm(false);engine.apply()}}>确认应用 {choices.length} 部作品</button><button type="button" disabled={blocked} onClick={()=>setConfirm(false)}>继续核对</button></div></div>}
    </section>
    <section hidden={tab!=='json'} aria-label="JSON 恢复差异"><JsonImportPanel onChanged={onChanged} onRestored={()=>engine.reset()} onBusy={setJsonBusy} onDraft={setJsonDraft}/></section>
    <section hidden={tab!=='tools'} aria-label="资料整理入口"><p className="import-callout">资料整理独立保存，进入后仍需核对并确认。返回“导入与同步”可继续本次草稿；修改了已读取作品时，请重新读取来源再作取舍。</p><div className="import-tool-grid"><article><h3><i className="fa-solid fa-link" aria-hidden="true"/> 标准作品身份</h3><p>核对同名、季度和私人关联。身份未明确的作品不能直接同步。</p><button type="button" onClick={()=>manage(()=>onIdentity(null))}>核对标准作品</button></article><article><h3><i className="fa-solid fa-tags" aria-hidden="true"/> 私人标签整理</h3><p>沿用当前手账筛选范围，先预览再应用，保留自定义标记。</p><button type="button" disabled={cleanupDisabled} onClick={()=>manage(onTags)}>整理作品标签</button></article></div></section>
  </CurationDialog>
}
