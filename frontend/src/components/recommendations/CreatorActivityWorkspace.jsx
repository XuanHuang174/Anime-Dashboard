import {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {Link,useLocation} from 'react-router-dom'
import {seriesSession} from '../../hooks/useSeriesSession.js'
import {createActivityController} from '../../utils/creatorActivity.js'
import {CREDIT_KINDS,creditsNavigationState} from '../../utils/recommendationCredits.js'
import {watchRecommendationScope} from '../../utils/recommendationScopeMonitor.js'

export default function CreatorActivityWorkspace({client,scope,session,cache={},onReady}){
  const location=useLocation(),initial=useRef({...cache.query,page:cache.query?.page||1,snapshot:undefined})
  const controller=useMemo(()=>createActivityController({client,scope,initialQuery:initial.current,isCurrent:()=>seriesSession()===session,
    onChanged:()=>{window.dispatchEvent(new Event('creator-follows-changed'));try{localStorage.setItem('anime-dashboard:creators-invalidate:v1',String(Date.now()))}catch{/* No private payload. */}}}),[client,scope,session])
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot)
  const [query,setQuery]=useState(initial.current),data=state.data,busy=state.pending||state.writing
  const ready=useRef(onReady);ready.current=onReady
  useEffect(()=>{controller.activate();controller.load();return()=>controller.dispose()},[controller])
  useEffect(()=>{cache.query={...query,snapshot:undefined}},[cache,query])
  useLayoutEffect(()=>{if(data)ready.current?.()},[data])
  useEffect(()=>{if(data&&data.page!==query.page)setQuery(q=>({...q,page:data.page}))},[data,query.page])
  useEffect(()=>{
    const changed=()=>{if(!controller.isNotifying())controller.invalidate()},focus=()=>{if(document.visibilityState!=='hidden')changed()}
    const storage=e=>{if(['anime-dashboard:creators-invalidate:v1','anime-dashboard:recommendation-invalidate:v1'].includes(e.key))changed()}
    window.addEventListener('creator-follows-changed',changed);window.addEventListener('recommendation-data-changed',changed);window.addEventListener('storage',storage);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus)
    const timer=setInterval(changed,300000)
    return()=>{clearInterval(timer);window.removeEventListener('creator-follows-changed',changed);window.removeEventListener('recommendation-data-changed',changed);window.removeEventListener('storage',storage);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus)}
  },[controller])
  useEffect(()=>{
    if(scope!=='include_adult'||!data||!client.context)return
    const ctx=data.content_scope_context,monitor=watchRecommendationScope({deadline:ctx.scope_valid_until===null?null:Date.parse(ctx.scope_valid_until),probe:signal=>client.context(signal),
      onContext:value=>{if(value.content_scope_context?.scope_revision!==ctx.scope_revision)controller.invalidate()},onLost:()=>controller.invalidate()})
    return()=>monitor.dispose()
  },[client,controller,scope,data])
  const load=next=>{setQuery(next);controller.load(next)}
  return <section aria-label="关注动态">
    <div className="credits-panel"><h3>关注动态</h3><p>查看关注后新增收录的参与关系，不代表作品刚刚首播。上线前已有资料及恢复关注的历史内容不会集中补发。</p>
      <label className="creator-check"><input type="checkbox" checked={state.preferences?.notifications_enabled||false} disabled={busy||!state.preferences} onChange={e=>controller.preference(e.target.checked)}/>开启站内关注提醒</label>
      <p className="credits-caption">默认关闭；开启后只合并提醒默认安全范围内的新动态，不补发历史提醒。关闭提醒不影响动态和未读记录。</p>
    </div>
    <div className="credits-panel creator-filters"><label>动态类型<select value={query.kind||'all'} disabled={busy} onChange={e=>load({...query,page:1,kind:e.target.value,snapshot:undefined})}><option value="all">全部类型</option><option value="voice_actor">声优</option><option value="studio">制作公司</option></select></label>
      <label>阅读状态<select value={query.status||'all'} disabled={busy} onChange={e=>load({...query,page:1,status:e.target.value,snapshot:undefined})}><option value="all">全部动态</option><option value="unread">仅未读</option></select></label>
      <button className="rec-button" disabled={busy} onClick={()=>load({page:1,kind:'all',status:'all'})}>重置</button><button className="rec-button" disabled={busy} onClick={()=>load({...query,page:1,snapshot:undefined})}>刷新动态</button>
      <button className="rec-button rec-button--primary" disabled={busy||!data?.unread_count} onClick={()=>{if(window.confirm(`将本次筛选范围内 ${data.unread_count} 条未读动态标为已读？`))controller.mark('read_all')}}>本次筛选全部已读</button>
    </div>
    {state.pending&&<p role="status">正在读取关注动态…</p>}{state.notice&&<p role="status">{state.notice}</p>}
    {state.error&&<div className="credits-notice" role="alert"><p>{state.error}</p><button className="rec-button" disabled={busy} onClick={()=>load({...query,page:1,snapshot:undefined})}>重新读取动态</button></div>}
    {data&&<><p className="credits-caption">最近 {data.window_days} 天 · 本次筛选 {data.count} 条 · 未读 {data.unread_count} 条{data.truncated?' · 仅显示最新 1000 条，可按类型缩小范围':''}</p>
      {!data.count&&<div className="credits-panel"><h3>暂无可展示的关注动态</h3><p>后续有有效参与资料新增时会显示在这里。浏览和刷新不会自动标记已读。</p></div>}
      <ul className="creator-follow-grid">{data.results.map(row=><li className="credits-panel" key={row.id}><p className="creator-eyebrow">{CREDIT_KINDS[row.kind]} · {row.is_read?'已读':'未读'}</p><h3>{row.person_name} · 参与资料新增</h3><p><strong>{row.title}</strong></p><p className="credits-caption">资料入库：{new Date(row.published_at).toLocaleString('zh-CN')} · 放送时期：{row.release_period||'待补充'}</p>
        <div className="creator-profile-actions"><Link className="rec-button" to={`/recommendations/credits/${row.kind}/${row.person_id}`} state={creditsNavigationState(location,scope)}>档案与参与作品 ↗</Link><button className="rec-button" disabled={busy} onClick={()=>controller.mark(row.is_read?'unread':'read',row.id)}>{row.is_read?'标为未读':'标为已读'}</button></div>
      </li>)}</ul>
      {data.count>0&&<nav className="credits-pagination" aria-label="关注动态分页"><button className="rec-button" disabled={busy||data.page===1} onClick={()=>load({...query,page:data.page-1,snapshot:data.snapshot})}>上一页</button><span>{data.page} / {Math.max(1,Math.ceil(data.count/20))}</span><button className="rec-button" disabled={busy||data.page*20>=data.count} onClick={()=>load({...query,page:data.page+1,snapshot:data.snapshot})}>下一页</button></nav>}
    </>}
  </section>
}
