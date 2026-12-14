import { useEffect,useState } from 'react'
import { useLocation } from 'react-router-dom'

// Keep a single live announcement. Skeletons reserve space without implying
// invented progress or exposing stale results under new search conditions.
export default function PublicLoading({variant='rows',label='正在读取作品资料',onRetry,children}) {
  const [slow,setSlow]=useState(false)
  useEffect(()=>{const timer=setTimeout(()=>setSlow(true),8000);return()=>clearTimeout(timer)},[])
  return <div className={`workspace-loading workspace-loading--${variant}`} aria-busy="true">
    <div className="workspace-loading-status" role="status" aria-live="polite"><span className="workspace-loading-mark" aria-hidden="true"><i/><i/><i/></span><span>{slow?'读取时间较长，请稍候或重试。':label}</span>{slow&&onRetry&&<button type="button" onClick={onRetry}>重新读取</button>}</div>
    {children ?? <div className={variant === 'catalog' ? 'discovery-skeletons' : 'workspace-skeletons'} aria-hidden="true">{Array.from({length:variant==='catalog'?10:variant==='detail'?1:variant==='posters'?5:variant==='home'?3:4},(_,i)=><div className="workspace-skeleton" key={i}><i/><div><b/><span/><span/></div></div>)}</div>}
  </div>
}

export function PublicRouteLoading() {
  const {pathname}=useLocation(),detail=pathname.startsWith('/discover/'),name=pathname==='/feedback'?'反馈与建议':pathname==='/pick'?'帮我选番剧':pathname==='/season'?'本季与放送':pathname==='/rankings'?'榜单与数据':detail?'作品资料':'动画目录'
  return <main className="workspace-route-loading"><header className="workspace-title"><h1>{name}</h1></header><PublicLoading variant={detail?'detail':'rows'} label={`正在打开${name}`}/></main>
}
