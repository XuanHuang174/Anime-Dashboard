export const PICK_VERSION='quick-pick.e2.v1'
const natural=n=>Number.isSafeInteger(n)&&n>=0
const token=t=>typeof t==='string'&&t.length>0&&t.length<=1500
const intents=new Map()
export function pickIntent(key,owner,value) {
  for(const [k,v] of intents)if(v.source==='mine'&&v.owner!==owner)intents.delete(k)
  if(value){intents.delete(key);intents.set(key,{...value,owner});if(intents.size>16)intents.delete(intents.keys().next().value)}
  const saved=intents.get(key);return saved?.owner===owner?saved:null
}
export function decidePick(size, previous=-1, random=Math.random) {
  if(size<1)return -1
  if(size===1)return 0
  if(previous<0)return Math.floor(random()*size)
  const index=Math.floor(random()*(size-1))
  return index>=previous?index+1:index
}

// Store positions, never the candidate records. Re-read every group with its own signature.
function acceptGroup(data, round) {
  const entries=round?.entries.slice() || []
  let index=round?.index ?? 0
  const chosen=entries[index]?.chosen ?? -1
  entries[index]={cursor:data.cursor,chosen:chosen<data.results.length?chosen:-1}
  if(entries.length>32){entries.shift();index--}
  return {entries,index,seen:Math.max(round?.seen||0,data.seen)}
}
export function validatePick(d,source,conditions,session) {
  const invalid=()=>{throw new Error('选片结果格式或归属已变化，请重新选择。')}
  if(d?.version!==PICK_VERSION||d.source!==source||d.conditions?.tag!==conditions.tag||d.conditions?.type!==conditions.type
    ||(source==='public'?d.owner_id!==null:session!==`subject:${d.owner_id}`)||!natural(d.count)||!natural(d.seen)||d.seen>d.count
    ||!Array.isArray(d.results)||d.results.length>3||d.results.length> d.seen||d.count>0&&!d.results.length
    ||d.count===0&&d.results.length||!token(d.cursor)||!(d.next===null||token(d.next))
    ||Boolean(d.next)!==(d.seen<d.count)||!Array.isArray(d.filters?.tags)||!d.filters.tags.every(t=>typeof t==='string')
    ||!Array.isArray(d.filters.types)||!d.filters.types.every(t=>typeof t==='string')||d.policy?.writes!==false||d.policy.personalized!==false)invalid()
  const seen=new Set()
  for(const r of d.results){
    if(!r||seen.has(r.key)||!['title','original','season','type','cover','href'].every(k=>typeof r[k]==='string')
      ||!Array.isArray(r.tags)||!r.tags.every(t=>typeof t==='string')||!(r.score===null||typeof r.score==='number'&&Number.isFinite(r.score)&&r.score>=0&&r.score<=10)
      ||(source==='public'? !Number.isSafeInteger(r.bangumi_id)||r.bangumi_id<1||r.key!==`public:${r.bangumi_id}`||r.record_id!==null||r.href!==`/discover/${r.bangumi_id}`
        :!Number.isSafeInteger(r.record_id)||r.record_id<1||r.key!==`mine:${r.record_id}`||r.bangumi_id!==null||r.href!==`/dashboard?record=${r.record_id}`))invalid()
    seen.add(r.key)
  }
  return d
}
export function createPickController({client,getSession,onIntent=()=>{}}) {
  const owner=getSession(),listeners=new Set();let alive=true,serial=0,abort,last=null
  let state={status:'idle',data:null,error:'',conflict:false}
  const emit=patch=>{state={...state,...patch};listeners.forEach(fn=>fn())}
  const current=id=>alive&&serial===id&&owner===getSession()
  const remember=({source,conditions,cursor},round)=>onIntent({source,conditions:{...conditions},cursor,round})
  const read=async(source,conditions,cursor='',round=null)=>{
    if(!alive||getSession()!==owner||source==='mine'&&owner==='anonymous')return false
    const id=++serial;abort?.abort();abort=new AbortController();last={source,conditions:{...conditions},cursor,round};emit({status:'loading',data:null,error:'',conflict:false,round:null})
    try{
      const {data}=await client.get(source==='mine'?'quick-pick/mine/':'quick-pick/',{params:{...conditions,...(cursor?{cursor}:{})},signal:abort.signal,optionalAuth:source==='public',connectionRetry:false})
      if(!current(id))return false
      validatePick(data,source,conditions,owner)
      const accepted=acceptGroup(data,round)
      emit({status:'ready',data,error:'',round:accepted})
      remember(data,accepted)
      return true
    }catch(error){
      if(!current(id))return false
      const conflict=error?.response?.status===409,expired=error?.response?.status===401
      emit({status:'error',data:null,failed:{source,conditions},conflict,expired,
        error:expired?'登录已过期，请重新登录后查看自己的想看。':conflict?'候选范围已变化或本次选片已过期，请重新选片。':'这次选片暂未完成，请重试，条件已保留。'})
      return false
    }
  }
  return {subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,read,
    move(step){
      const {data,round}=state
      if(!data||![-1,1].includes(step))return false
      const index=round.index+step
      const cursor=round.entries[index]?.cursor || (step===1 && data.next)
      if(!cursor)return false
      return read(data.source,data.conditions,cursor,{...round,index})
    },
    decide(cancel=false){
      const {data,round}=state
      if(!data?.results.length||owner!==getSession()||!alive)return
      const {entries,index}=round
      const chosen=cancel?-1:decidePick(data.results.length,entries[index].chosen)
      const updated={...round,entries:entries.map((entry,i)=>i===index?{...entry,chosen}:entry)}
      emit({round:updated})
      remember(data,updated)
    },
    retry:()=>last&&!state.conflict?read(last.source,last.conditions,last.cursor,last.round):false,
    activate(){alive=true},dispose(){alive=false;serial++;abort?.abort();state={status:'idle',data:null,error:'',conflict:false};listeners.clear()}}
}
