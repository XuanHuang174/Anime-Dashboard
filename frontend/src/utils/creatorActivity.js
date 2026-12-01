import {checkScopeResponse} from './recommendationContentScope.js'
import {creditId,CREDIT_KINDS} from './recommendationCredits.js'
import {creatorError} from './creators.js'
import {createCreatorRefresh,creatorAccessLost} from './creatorRefresh.js'
const count=v=>Number.isSafeInteger(v)&&v>=0
const text=(v,max=2000)=>typeof v==='string'&&v.length<=max
function invalid(){throw new Error('关注动态格式不兼容，请重新读取。')}
export function validateActivityPreferences(data){
  if(data?.contract_version!=='creators.activity.preferences.v1'||!count(data.revision)||typeof data.notifications_enabled!=='boolean')invalid()
  return data
}
export function validateCreatorActivity(data,query={},scope='safe'){
  checkScopeResponse(data,scope)
  if(data?.contract_version!=='creators.activity.v1'||data.content_scope_context?.content_scope!==scope||data.page!==(query.page||1)||data.page_size!==20
    ||!count(data.count)||data.count>1000||!count(data.unread_count)||data.unread_count>data.count||typeof data.truncated!=='boolean'||data.window_days!==90||data.limit!==1000
    ||data.conditions?.kind!==(query.kind||'all')||data.conditions?.status!==(query.status||'all')||!text(data.snapshot,4096)||!data.snapshot
    ||!count(data.server_time)||!count(data.expires_at)||data.expires_at<=data.server_time||data.expires_at-data.server_time>600
    ||!Array.isArray(data.results)||data.results.length!==Math.min(20,Math.max(0,data.count-(data.page-1)*20)))invalid()
  validateActivityPreferences(data.preferences)
  const ids=new Set()
  for(const row of data.results){
    if(!count(row.id)||row.id===0||ids.has(row.id)||!creditId(row.person_id)||!creditId(row.bangumi_id)||!Object.hasOwn(CREDIT_KINDS,row.kind)
      ||!text(row.person_name,500)||!text(row.title,500)||!text(row.release_period,40)||!text(row.published_at,64)||!Number.isFinite(Date.parse(row.published_at))||typeof row.is_read!=='boolean'
      ||query.kind&&query.kind!=='all'&&row.kind!==query.kind||query.status==='unread'&&row.is_read)invalid()
    ids.add(row.id)
  }
  return data
}
export function createActivityController({client,scope='safe',initialQuery={},isCurrent=()=>true,onChanged=()=>{}}){
  let active=true,serial=0,request=null,writing=null,notifying=false,query={page:1,kind:'all',status:'all',...initialQuery}
  let state={data:null,preferences:null,pending:false,writing:false,error:'',notice:''}
  const listeners=new Set(),emit=patch=>{state={...state,...patch};listeners.forEach(f=>f())}
  const current=(n,req)=>active&&isCurrent()&&n===serial&&!req.signal.aborted
  const refresh=createCreatorRefresh({client,params:{mode:'activity'},scope,getState:()=>state,current:()=>active&&isCurrent(),
    load:()=>load({...query,snapshot:undefined},true),clear:()=>invalidate(),notice:notice=>emit({notice})})
  function invalidate(){request?.abort();serial++;emit({data:null,preferences:null,pending:false,error:'关注动态或访问范围已变化，请重新读取。'})}
  async function load(params=query,quiet=false){
    if(writing)return null
    request?.abort();const req=request=new AbortController(),n=++serial;query={...params}
    const previous=state.data
    emit({pending:!quiet,...(!quiet?{data:null}:{}),error:''})
    try{const raw=await client.creatorActivity(query,req.signal);if(!current(n,req))return null
      const data=validateCreatorActivity(raw,query,scope)
      if(state.preferences&&data.preferences.revision<state.preferences.revision)invalid()
      if(data.page>Math.max(1,Math.ceil(data.count/20)))return load({...query,page:Math.max(1,Math.ceil(data.count/20)),snapshot:data.snapshot})
      refresh.loaded();emit({data,preferences:data.preferences,pending:false});return data
    }catch(error){if(!current(n,req))return null
      emit({pending:false,...(previous&&!creatorAccessLost(error)&&(!error.response||error.response.status>=500||error.response.status===429)?{data:previous,notice:'更新暂未成功，保留上次内容，可稍后重新读取。'}:{data:null,error:error.message==='关注动态格式不兼容，请重新读取。'?error.message:creatorError(error)})})
      try{const raw=await client.creatorActivityPreferences(req.signal);if(current(n,req)){const preferences=validateActivityPreferences(raw);if(!state.preferences||preferences.revision>=state.preferences.revision)emit({preferences})}}catch{/* Feed failure remains visible; no implicit opt-in. */}
      return null
    }
  }
  async function perform(operation,body){
    if(writing||state.pending||!active||!isCurrent())return null
    const req=writing=new AbortController(),n=serial
    emit({writing:true,error:'',notice:''})
    try{const raw=await client[operation](body,req.signal);if(!current(n,req))return null
      if(operation==='saveCreatorActivityPreferences')validateActivityPreferences(raw)
      else if(raw?.contract_version!=='creators.activity.mark.v1'||!count(raw.revision)||!count(raw.processed)||raw.processed>1000)invalid()
      if(state.preferences&&raw.revision<state.preferences.revision)invalid()
      const preferences=operation==='saveCreatorActivityPreferences'?raw:{...state.preferences,revision:raw.revision}
      writing=null;emit({writing:false,preferences,notice:operation==='saveCreatorActivityPreferences'?'站内关注提醒设置已保存。':'动态标记已保存。'})
      notifying=true;try{onChanged()}catch{/* Keep confirmed acknowledgement. */}finally{notifying=false}
      await load({...query,page:1,snapshot:undefined});return raw
    }catch(error){if(current(n,req))emit({error:creatorError(error),...([401,403,404,409].includes(error?.response?.status)||error?.scopeLost?{data:null}:{})});return null}
    finally{if(writing===req)writing=null;if(active&&isCurrent())emit({writing:false})}
  }
  return {subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,load,isNotifying:()=>notifying,
    activate(){active=true;refresh.activate()},dispose(){active=false;serial++;request?.abort();writing?.abort();refresh.dispose()},
    invalidate,checkRefresh:force=>refresh.check(force),
    mark(action,id){if(!state.data)return Promise.resolve(null);return perform('markCreatorActivity',{action,...state.data.conditions,snapshot:state.data.snapshot,...(id?{publication_id:id}:{})})},
    preference(enabled){if(!state.preferences)return Promise.resolve(null);return perform('saveCreatorActivityPreferences',{revision:state.preferences.revision,notifications_enabled:enabled})}}
}
