import {checkScopeResponse} from './recommendationContentScope.js'

export const creatorAccessLost = error => error?.scopeLost || [401,403,404,409].includes(error?.response?.status)
  || ['credits_disabled','credits_snapshot_changed','recommendation_snapshot_changed'].includes(error?.response?.data?.code)

// Focus is a scheduling opportunity, not evidence that the data has changed.
export function createCreatorRefresh({client,params,scope,getState,load,clear,notice,current,clock=Date.now}) {
  let checked=0,request=null,editing=false,disposed=false
  return {
    loaded(){checked=clock()},
    activate(){disposed=false},
    dispose(){disposed=true;request?.abort();request=null},
    setEditing(value){editing=value;if(!value)this.check(true)},
    async check(force=false){
      const state=getState()
      if(disposed||!current()||request||state.pending||state.writing||!state.data||!force&&clock()-checked<300000)return
      checked=clock()
      const original=state.data,req=request=new AbortController()
      try{
        const data=client.creatorRefresh?await client.creatorRefresh(params,req.signal):null
        if(disposed||!current()||req.signal.aborted||getState().data!==original)return
        if(data){
          checkScopeResponse(data,scope)
          if(data.contract_version!=='creators.refresh.v1'||typeof data.refresh_revision!=='string'||!data.refresh_revision
            ||data.refresh_valid_until!==null&&!Number.isFinite(Date.parse(data.refresh_valid_until)))throw new Error('刷新检查返回无效。')
        }
        const expired=original.expires_at&&clock()>=original.expires_at*1000-300000
        if(!data||data.refresh_revision!==original.refresh_revision||expired){
          if(editing){notice('资料已有更新，当前编辑草稿仍保留；保存时会核对版本。');return}
          await load()
        }else notice('')
      }catch(error){
        if(!disposed&&current()&&!req.signal.aborted&&getState().data===original){
          if(creatorAccessLost(error))clear()
          else notice('暂时未能检查更新，保留上次内容。可稍后刷新重试。')
        }
      }finally{if(request===req)request=null}
    },
  }
}

export function watchCreatorRefresh(controller,getData){
  const changed=()=>{if(!controller.isNotifying())controller.checkRefresh(true)}
  const focus=()=>{if(document.visibilityState!=='hidden')controller.checkRefresh()}
  const storage=e=>{if(['anime-dashboard:creators-invalidate:v1','anime-dashboard:recommendation-invalidate:v1'].includes(e.key))changed()}
  window.addEventListener('creator-follows-changed',changed);window.addEventListener('recommendation-data-changed',changed)
  window.addEventListener('storage',storage);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus)
  let expired=false
  const timer=setInterval(()=>{
    const data=getData(),deadline=Date.parse(data?.refresh_valid_until)
    if(data&&Number.isFinite(deadline)&&Date.now()>=deadline){
      if(!expired){expired=true;controller.invalidate();controller.load()}
    }else {expired=false;if(document.visibilityState!=='hidden')controller.checkRefresh()}
  },1000)
  return()=>{clearInterval(timer);window.removeEventListener('creator-follows-changed',changed);window.removeEventListener('recommendation-data-changed',changed);window.removeEventListener('storage',storage);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus)}
}
