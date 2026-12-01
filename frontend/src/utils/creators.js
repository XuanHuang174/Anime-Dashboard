import {creditId, CREDIT_KINDS, creditsFailure} from './recommendationCredits.js'
import {checkScopeResponse} from './recommendationContentScope.js'
import {createCreatorRefresh,creatorAccessLost} from './creatorRefresh.js'
const count=v=>Number.isSafeInteger(v)&&v>=0
const text=(v,max=2000)=>typeof v==='string'&&v.length<=max
export function safeCreatorUrl(value) {
  if(typeof value!=='string'||!value) return null
  if(/^\/(?!\/)/.test(value)) return value
  try { const url=new URL(value); return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?value:null } catch { return null }
}
function invalid(){throw new Error('创作者资料格式不兼容，请重新读取。')}
export function validateFollow(row,kind,id) {
  if(!row||!Object.hasOwn(CREDIT_KINDS,row.kind)||!creditId(row.person_id)||!text(row.note)||typeof row.pinned!=='boolean'
    ||!Number.isFinite(Date.parse(row.created_at))||!Number.isFinite(Date.parse(row.updated_at))
    ||kind&&row.kind!==kind||id&&row.person_id!==id) invalid()
  return row
}
export function validateFollowAck(data,kind,id,deleted=false) {
  if(data?.contract_version!=='creators.follows.v1'||!count(data.revision)) invalid()
  if(deleted ? data.follow!==null : !data.follow) invalid()
  if(data.follow) validateFollow(data.follow,kind,id)
  return data
}
export function validateCreatorWorkspace(data,{kind,id,scope='safe'}) {
  checkScopeResponse(data,scope)
  const p=data?.profile,s=data?.statistics,e=data?.entity
  if(data?.contract_version!=='creators.workspace.v1'||data.content_scope_context?.content_scope!==scope||e?.kind!==kind||e.person_id!==id||!text(e.name,500)||!count(e.work_count)
    ||!count(data.follow_revision)||!p||!['available','basic'].includes(p.status)||!text(p.name,500)||!text(p.biography,20000)
    ||!Array.isArray(p.aliases)||p.aliases.some(a=>!text(a,500))||!Array.isArray(p.careers)||p.careers.some(c=>!text(c,64))
    ||!Number.isFinite(Date.parse(p.source_at))||!text(p.source_reference,500)||!count(p.revision)
    ||p.image_url!==null&&!safeCreatorUrl(p.image_url)||!s||!['total','recorded','completed','watching','plan','on_hold','rated_completed'].every(k=>count(s[k]))
    ||s.recorded>s.total||s.recorded!==s.completed+s.watching+s.plan+s.on_hold||s.rated_completed>s.completed
    ||s.average_score!==null&&(!Number.isFinite(s.average_score)||s.average_score<=0||s.average_score>10)
    ||(s.rated_completed===0)!==(s.average_score===null)||!text(s.detail)||!text(data.coverage?.detail)) invalid()
  if(data.follow!==null) validateFollow(data.follow,kind,id)
  return data
}
export function validateCreatorFollows(data,query={},scope='safe') {
  checkScopeResponse(data,scope)
  if(data?.contract_version!=='creators.follows.workspace.v1'||data.content_scope_context?.content_scope!==scope||!count(data.revision)||!count(data.count)||!count(data.total)
    ||data.total>1000||data.count>data.total||data.page!==(query.page||1)||data.page_size!==20||!Array.isArray(data.results)
    ||data.results.length!==Math.min(20,Math.max(0,data.count-(data.page-1)*20))
    ||query.revision!==undefined&&query.revision!==data.revision) invalid()
  const ids=new Set()
  for(const row of data.results){validateFollow(row);const key=`${row.kind}:${row.person_id}`
    if(ids.has(key)||query.kind&&row.kind!==query.kind||query.pinned&&row.pinned!==(query.pinned==='true')) invalid()
    ids.add(key)
    if(row.public_profile!==null&&(!text(row.public_profile?.name,500)||row.public_profile.image_url!==null&&!safeCreatorUrl(row.public_profile.image_url))) invalid()
  }
  return data
}
export function creatorError(error) {
  if(error?.response?.status===409) return '关注或资料已变化。请重新读取并核对，草稿尚未保存。'
  if(error?.response?.status===429) return '操作较频繁，请稍后重试，草稿仍保留。'
  if(error?.response?.status===400) return '输入无效，请检查备注长度或筛选条件。'
  return error?.response||error?.scopeLost?creditsFailure(error):error?.message==='创作者资料格式不兼容，请重新读取。'?error.message:'请求未确认，请重新读取当前状态后再操作。'
}
export function createCreatorController({client,mode='entity',kind,id,scope='safe',isCurrent=()=>true,onChanged=()=>{},initialQuery={page:1}}) {
  let state={data:null,pending:false,writing:false,error:'',notice:''},active=true,serial=0,request=null,writing=null,query={...initialQuery},notifying=false
  const listeners=new Set(),emit=patch=>{state={...state,...patch};listeners.forEach(fn=>fn())}
  const current=(n,req)=>active&&isCurrent()&&serial===n&&!req.signal.aborted
  const refresh=createCreatorRefresh({client,params:{mode,...(mode==='entity'?{kind,person_id:id}:{})},scope,getState:()=>state,
    current:()=>active&&isCurrent(),load:()=>load({...query,revision:undefined},true),clear:()=>invalidate(),notice:notice=>emit({notice})})
  function invalidate(){request?.abort();serial++;emit({data:null,pending:false,error:'访问范围或资料已变化，请重新读取。'})}
  async function load(params=query,quiet=false){
    if(writing) return null
    request?.abort();const req=request=new AbortController(),n=++serial;query={...params}
    const previous=state.data
    emit({pending:!quiet,error:'',...(!quiet?{data:null}:{})})
    try {const raw=mode==='entity'?await client.creatorWorkspace(kind,id,req.signal):await client.creatorFollows(query,req.signal)
      if(!current(n,req))return null
      const data=mode==='entity'?validateCreatorWorkspace(raw,{kind,id,scope}):validateCreatorFollows(raw,query,scope)
      if(mode==='follows'&&data.page>Math.max(1,Math.ceil(data.count/20))) return load({...query,page:Math.max(1,Math.ceil(data.count/20)),revision:data.revision})
      refresh.loaded();emit({data,pending:false});return data
    } catch(error){if(current(n,req))emit({pending:false,...(previous&&!creatorAccessLost(error)&&(!error.response||error.response.status>=500||error.response.status===429)?{data:previous,notice:'更新暂未成功，保留上次内容，可稍后重新读取。'}:{error:creatorError(error),data:null})});return null}
  }
  return {subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,load,isNotifying:()=>notifying,
    activate(){active=true;refresh.activate()},dispose(){active=false;serial++;request?.abort();writing?.abort();refresh.dispose()},
    invalidate,checkRefresh:force=>refresh.check(force),setEditing:value=>refresh.setEditing(value),
    async inspect(target){const req=new AbortController(),n=serial
      const raw=await client.creatorFollow(target.kind,target.person_id,req.signal)
      if(!active||!isCurrent()||serial!==n) return null
      if(raw?.contract_version!=='creators.follows.v1'||!count(raw.revision)) invalid()
      if(raw.follow!==null)validateFollow(raw.follow,target.kind,target.person_id)
      return raw
    },
    async mutate(target,action,body){
      if(writing||!active||!isCurrent())return null
      request?.abort();const req=writing=new AbortController(),n=++serial
      emit({writing:true,error:'',notice:''})
      try {const method=action==='create'?'createCreatorFollow':action==='delete'?'deleteCreatorFollow':'updateCreatorFollow'
        const raw=await client[method](target.kind,target.person_id,body,req.signal)
        if(!current(n,req))return null
        const ack=validateFollowAck(raw,target.kind,target.person_id,action==='delete')
        if(ack.revision<body.revision)invalid()
        writing=null;emit({writing:false,notice:action==='delete'?'已取消关注。':'关注资料已保存。'})
        notifying=true;try{onChanged()}catch{/* Saved acknowledgement remains valid. */}finally{notifying=false}
        await load({...query,revision:undefined});return ack
      }catch(error){if(current(n,req))emit({error:creatorError(error),...([401,403,404].includes(error?.response?.status)||error?.scopeLost?{data:null}:{})});return null}
      finally{if(writing===req)writing=null;if(active&&isCurrent())emit({writing:false})}
    }}
}
