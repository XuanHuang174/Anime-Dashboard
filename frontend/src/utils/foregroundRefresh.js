// Per mounted query. Only timing and invalidation state live here, never user data.
export const freshness={airing:600000,season:1800000,ranking:900000,private:120000}
export function refreshGate({ttl,run,blocked,now=Date.now}){
  let checked=now(),busy=false,dirty=false,waiting=false,closed=false
  async function wake(force=false){
    if(closed)return
    dirty ||= force
    const age=now()-checked
    if(!dirty&&age>=0&&age<ttl)return
    if(busy||blocked()){waiting=true;return}
    dirty=false
    waiting=false
    busy=true
    try{await run()}finally{
      busy=false
      checked=now()
      if(dirty&&!closed)void wake()
    }
  }
  return {wake,flush:()=>{if(waiting||dirty)void wake()},close:()=>{closed=true}}
}

export function watchForeground({ttl,run,personal=false}){
  const blocked=()=>document.hidden||!!document.querySelector('dialog[open],.discovery-entry-form,.plan-form')
  const gate=refreshGate({ttl,run,blocked})
  const visible=()=>{if(!document.hidden)void gate.wake()}
  const change=()=>{if(personal)void gate.wake(true)}
  const storage=e=>{if(e.key==='anime-dashboard:recommendation-invalidate:v1')change()}
  const observer=new MutationObserver(gate.flush)
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open']})
  window.addEventListener('focus',visible)
  window.addEventListener('pageshow',visible)
  document.addEventListener('visibilitychange',visible)
  if(personal){
    window.addEventListener('storage',storage)
    window.addEventListener('recommendation-data-changed',change)
  }
  return ()=>{
    gate.close()
    observer.disconnect()
    window.removeEventListener('focus',visible)
    window.removeEventListener('pageshow',visible)
    document.removeEventListener('visibilitychange',visible)
    window.removeEventListener('storage',storage)
    window.removeEventListener('recommendation-data-changed',change)
  }
}

export const temporaryFailure=error=>!error.response?.status||error.response.status===429||error.response.status>=500
