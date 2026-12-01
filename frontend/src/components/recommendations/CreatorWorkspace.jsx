import {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {Link,useLocation,useNavigate} from 'react-router-dom'
import CreatorActivityWorkspace from './CreatorActivityWorkspace.jsx'
import {seriesSession} from '../../hooks/useSeriesSession.js'
import {CREDIT_KINDS,creditsNavigationState} from '../../utils/recommendationCredits.js'
import {createCreatorController,creatorError,safeCreatorUrl} from '../../utils/creators.js'
import {watchRecommendationScope} from '../../utils/recommendationScopeMonitor.js'
import RecommendationDialog from './RecommendationDialog.jsx'
import {CreditsIcon} from './CreditsEntry.jsx'
import '../../styles/creator-workspace.css'

function notifyCreators(){window.dispatchEvent(new Event('creator-follows-changed'));try{localStorage.setItem('anime-dashboard:creators-invalidate:v1',String(Date.now()))}catch{/* No private data stored. */}}
function useCreator({client,mode,kind,id,scope,session,initialQuery}) {
  const initial=useRef(initialQuery)
  const controller=useMemo(()=>createCreatorController({client,mode,kind,id,scope,initialQuery:initial.current,isCurrent:()=>seriesSession()===session,onChanged:notifyCreators}),[client,mode,kind,id,scope,session])
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot)
  useEffect(()=>{controller.activate();controller.load();return()=>controller.dispose()},[controller])
  useEffect(()=>{
    const changed=()=>{if(!controller.isNotifying())controller.invalidate()},focus=()=>{if(document.visibilityState!=='hidden')changed()}
    const storage=e=>{if(['anime-dashboard:creators-invalidate:v1','anime-dashboard:recommendation-invalidate:v1'].includes(e.key))changed()}
    window.addEventListener('creator-follows-changed',changed);window.addEventListener('recommendation-data-changed',changed);window.addEventListener('storage',storage);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus)
    const timer=setInterval(changed,300000)
    return()=>{clearInterval(timer);window.removeEventListener('creator-follows-changed',changed);window.removeEventListener('recommendation-data-changed',changed);window.removeEventListener('storage',storage);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus)}
  },[controller])
  useEffect(()=>{
    if(scope!=='include_adult'||!state.data||!client.context)return
    const context=state.data.content_scope_context
    const monitor=watchRecommendationScope({deadline:context.scope_valid_until===null?null:Date.parse(context.scope_valid_until),probe:signal=>client.context(signal),
      onContext:data=>{if(data.content_scope_context?.scope_revision!==context.scope_revision)controller.invalidate()},onLost:()=>controller.invalidate()})
    return()=>monitor.dispose()
  },[controller,scope,state.data,client])
  return [controller,state]
}
export function CreatorAvatar({url,name,kind}) {
  const [failed,setFailed]=useState(false)
  useEffect(()=>setFailed(false),[url])
  return <div className={`creator-avatar creator-avatar--${kind}`}>
    {safeCreatorUrl(url)&&!failed?<img src={url} alt={`${name}的${kind==='studio'?'标志':'头像'}`} loading="lazy" onError={()=>setFailed(true)}/>:<CreditsIcon kind={kind}/>}
  </div>
}
function FollowEditor({controller,target,revision,onClose}) {
  const initial=useRef(target),[note,setNote]=useState(target.note||''),[pinned,setPinned]=useState(!!target.pinned)
  const [version,setVersion]=useState(revision),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[removing,setRemoving]=useState(false),[exists,setExists]=useState(true)
  const live=useRef(true)
  useEffect(()=>{live.current=true;return()=>{live.current=false}},[])
  const dirty=note!==initial.current.note||pinned!==initial.current.pinned
  const close=()=>{if(!busy&&(!dirty||window.confirm('放弃尚未保存的关注备注和置顶修改？')))onClose()}
  useEffect(()=>{const warn=e=>{if(dirty){e.preventDefault();e.returnValue=''}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn)},[dirty])
  const save=async action=>{setBusy(true);setError('');const result=await controller.mutate(target,action,action==='delete'?{revision:version}:{revision:version,note,pinned})
    if(!live.current)return
    setBusy(false);if(result)onClose();else setError(controller.getSnapshot().error||'保存未确认。可保留草稿重新核对当前关注状态，再决定是否保存。')}
  const recheck=async()=>{setBusy(true);setError('');try{const data=await controller.inspect(target);if(!live.current||!data)return
    setVersion(data.revision);setExists(!!data.follow);setNotice(data.follow?'已核对最新关注版本，当前草稿仍未保存。':'此项已被取消关注。请关闭面板后重新读取。')
  }catch(error){if(live.current)setError(creatorError(error))}finally{if(live.current)setBusy(false)}}
  return <RecommendationDialog kind="creator-edit" title="管理私人关注" busy={busy} onClose={close} closeOnBackdrop={false}
    footer={<div className="creator-editor-footer"><button type="button" className="rec-button rec-button--primary" disabled={busy||!exists||removing} onClick={()=>save('update')}>{busy?'正在处理…':'保存关注修改'}</button><button type="button" className="rec-button" disabled={busy} onClick={close}>取消</button></div>}>
    <p><strong>{CREDIT_KINDS[target.kind]} · Bangumi person {target.person_id}</strong></p>
    <p className="credits-caption"><i className="fa-solid fa-lock" aria-hidden="true"/> 仅本人可见。备注与置顶不修改公开档案。</p>
    <label className="creator-field">私人备注<textarea value={note} maxLength={2000} rows={5} disabled={busy||removing} onChange={e=>setNote(e.target.value)}/><small>{note.length} / 2000</small></label>
    <label className="creator-check"><input type="checkbox" checked={pinned} disabled={busy||removing} onChange={e=>setPinned(e.target.checked)}/>置顶此关注</label>
    {notice&&<p role="status" className="credits-notice">{notice}</p>}{error&&<div role="alert"><p>{error}</p><button type="button" className="rec-button" disabled={busy} onClick={recheck}>保留草稿，重新核对</button></div>}
    <div className="creator-remove">{removing?<><p>确认取消此关注？私人备注与置顶会一并移除。</p><button className="rec-button creator-danger" disabled={busy||!exists} onClick={()=>save('delete')}>确认取消关注</button><button className="rec-button" disabled={busy} onClick={()=>setRemoving(false)}>继续关注</button></>:<button className="series-link" disabled={busy} onClick={()=>setRemoving(true)}>取消关注…</button>}</div>
  </RecommendationDialog>
}
function Feedback({state,onRetry}){return <>{state.pending&&<p role="status">正在读取创作者资料…</p>}{state.error&&<div className="credits-notice" role="alert"><p>{state.error}</p><button className="rec-button" disabled={state.writing} onClick={onRetry}>重新读取</button></div>}{state.notice&&<p role="status">{state.notice}</p>}</>}
export function CreatorProfilePanel({client,kind,person,scope,session}) {
  const [controller,state]=useCreator({client,mode:'entity',kind,id:person,scope,session}),[editing,setEditing]=useState(false)
  const data=state.data,p=data?.profile,s=data?.statistics
  return <section className="credits-panel creator-profile" aria-label="创作者档案" aria-busy={state.pending}>
    <Feedback state={state} onRetry={()=>controller.load()}/>
    {data&&<><div className="creator-profile-main"><CreatorAvatar url={p.image_url} name={p.name} kind={kind}/><div className="creator-profile-copy"><p className="creator-eyebrow">{CREDIT_KINDS[kind]}档案 · Bangumi person {person}</p><h2>{p.name}</h2>
      {p.aliases.length>0&&<p className="creator-aliases">别名：{p.aliases.filter(a=>a!==p.name).join(' · ')||'暂无其他已收录别名'}</p>}
      <p className="creator-careers">{p.careers.map(c=>({seiyu:'声优',producer:'制作',mangaka:'漫画家',artist:'艺术创作',writer:'编剧',actor:'演员',illustrator:'插画',musician:'音乐',director:'导演'}[c]||c)).join(' · ')||'职业资料待补充'}</p>
      <div className="creator-profile-actions">{data.follow?<button className="rec-button rec-button--primary" disabled={state.writing} onClick={()=>setEditing({...data.follow,name:p.name})}>✓ 已关注 · 管理</button>:<button className="rec-button rec-button--primary" disabled={state.writing} onClick={()=>controller.mutate({kind,person_id:person},'create',{revision:data.follow_revision})}>{state.writing?'正在关注…':'+ 关注'}</button>}
      {safeCreatorUrl(p.source_reference)&&<a className="rec-button" href={p.source_reference} target="_blank" rel="noopener noreferrer">来源资料 ↗</a>}</div></div></div>
      {p.biography?<details className="creator-biography"><summary>人物／公司简介</summary><p>{p.biography}</p></details>:<p className="credits-caption">简介暂未收录，后续按来源补充。</p>}
      <p className="credits-caption">资料来源时间：{new Date(p.source_at).toLocaleDateString('zh-CN')} · {data.coverage.detail}</p>
      <dl className="creator-statistics" aria-label="我的观看统计">{[['当前范围作品',s.total],['我已看完',s.completed],['在看',s.watching],['想看',s.plan],['搁置',s.on_hold],['已看完作品均分',s.average_score===null?'未评分':s.average_score.toFixed(1)]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p className="credits-caption">{s.detail}{s.rated_completed>0?` 共 ${s.rated_completed} 部计入均分。`:''}</p>
      {data.follow?.note&&<div className="creator-note"><strong>我的私人备注</strong><p>{data.follow.note}</p></div>}
    </>}
    {editing&&<FollowEditor controller={controller} target={editing} revision={data?.follow_revision??0} onClose={()=>setEditing(false)}/>}
  </section>
}
export function CreatorFollowsWorkspace({client,scope,session,cache={},onReady}) {
  const initial=useRef({...cache.query,page:cache.query?.page||1,revision:undefined})
  const location=useLocation(),navigate=useNavigate(),[controller,state]=useCreator({client,mode:'follows',scope,session,initialQuery:initial.current})
  const activityTab=new URLSearchParams(location.search).get('tab')==='activity'
  const [query,setQuery]=useState(initial.current),[draft,setDraft]=useState(cache.draft||{q:'',kind:'',pinned:''}),[editing,setEditing]=useState(null)
  useEffect(()=>{cache.query=query;cache.draft=draft},[cache,query,draft])
  const data=state.data,disabled=state.pending||state.writing
  const ready=useRef(onReady);ready.current=onReady
  useLayoutEffect(()=>{if(data)ready.current?.()},[data])
  useEffect(()=>{if(data&&data.page!==query.page)setQuery(q=>({...q,page:data.page,revision:data.revision}))},[data,query.page])
  const load=next=>{setQuery(next);controller.load(next)}
  const search=e=>{e.preventDefault();load(Object.fromEntries(Object.entries({...draft,q:draft.q.trim(),page:1}).filter(([,v])=>v!=='')))}
  return <section className="creator-follows" aria-label="我的创作者关注">
    <div className="credits-panel creator-follows-heading"><h2><i className="fa-solid fa-user-check" aria-hidden="true"/> 我的关注</h2><p>把喜欢的声音与制作留下来。</p><p className="credits-caption"><i className="fa-solid fa-lock" aria-hidden="true"/> 仅本人可见 · 备注和置顶独立保存 · 暂不可用的资料仍保留关注</p>
      <nav className="creator-profile-actions" aria-label="关注内容"><button className="rec-button" aria-pressed={!activityTab} onClick={()=>navigate({search:''},{replace:true,state:location.state})}>关注列表</button><button className="rec-button" aria-pressed={activityTab} onClick={()=>navigate({search:'?tab=activity'},{replace:true,state:location.state})}>关注动态</button></nav>
    </div>
    {activityTab?<CreatorActivityWorkspace client={client} scope={scope} session={session} cache={cache.activity ||= {}} onReady={onReady}/>:<>
    <form className="credits-panel creator-filters" onSubmit={search}>
      <label>搜索关注<input value={draft.q} maxLength={100} onChange={e=>setDraft({...draft,q:e.target.value})} placeholder="姓名、别名、人物 ID 或私人备注"/></label>
      <label>关注类型<select value={draft.kind} onChange={e=>setDraft({...draft,kind:e.target.value})}><option value="">全部类型</option><option value="voice_actor">声优</option><option value="studio">制作公司</option></select></label>
      <label>置顶筛选<select value={draft.pinned} onChange={e=>setDraft({...draft,pinned:e.target.value})}><option value="">全部关注</option><option value="true">仅置顶</option><option value="false">未置顶</option></select></label>
      <button className="rec-button rec-button--primary" disabled={disabled} type="submit">筛选关注</button><button className="rec-button" disabled={disabled} type="button" onClick={()=>{setDraft({q:'',kind:'',pinned:''});load({page:1})}}>重置</button>
    </form>
    <Feedback state={state} onRetry={()=>controller.load({...query,revision:undefined})}/>
    {data&&<><p className="credits-caption">当前匹配 {data.count} / {data.total} 项 · 置顶优先，其余按关注时间展示。</p>
      {!data.count&&<div className="credits-panel"><h3>{data.total?'没有匹配的关注':'从一个熟悉的名字开始'}</h3><p>{data.total?'可调整筛选条件或重置后查看。':'在人物与制作中打开档案，即可关注声优或制作公司。'}</p><Link className="rec-button" to="/recommendations/credits" state={creditsNavigationState(location,scope)}>查找声优／制作公司 ↗</Link></div>}
      <ul className="creator-follow-grid">{data.results.map(row=><li className="credits-panel creator-follow-card" key={`${row.kind}:${row.person_id}`}><CreatorAvatar url={row.public_profile?.image_url} name={row.public_profile?.name||'创作者'} kind={row.kind}/><div className="creator-follow-copy"><p className="creator-eyebrow">{CREDIT_KINDS[row.kind]} · person {row.person_id}{row.pinned?' · ★ 置顶':''}</p><h3>{row.public_profile?.name||'当前范围暂无可用资料'}</h3>
        {!row.public_profile&&<p className="credits-caption">关注仍保留。可管理私人资料，或稍后重新读取。</p>}
        <p className="creator-note">{row.note||'尚未填写私人备注'}</p><p className="credits-caption">关注于 {new Date(row.created_at).toLocaleDateString('zh-CN')}</p>
        <div className="creator-profile-actions">{row.public_profile&&<Link className="rec-button rec-button--primary" to={`/recommendations/credits/${row.kind}/${row.person_id}`} state={creditsNavigationState(location,scope)}>档案与参与作品 ↗</Link>}<button className="rec-button" disabled={disabled} onClick={()=>setEditing({...row,revision:data.revision})}>管理关注</button></div>
      </div></li>)}</ul>
      {data.count>0&&<nav className="credits-pagination" aria-label="关注列表分页"><button className="rec-button" disabled={disabled||data.page<=1} onClick={()=>load({...query,page:data.page-1,revision:data.revision})}>上一页</button><span>{data.page} / {Math.max(1,Math.ceil(data.count/20))}</span><button className="rec-button" disabled={disabled||data.page*20>=data.count} onClick={()=>load({...query,page:data.page+1,revision:data.revision})}>下一页</button></nav>}
    </>}
    {editing&&<FollowEditor controller={controller} target={editing} revision={editing.revision} onClose={()=>{setEditing(null);controller.load({...query,revision:undefined})}}/>}
    </>}
  </section>
}
