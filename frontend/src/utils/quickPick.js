export const SLOT_VERSION='quick-pick.g8.v2'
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
function acceptGroup(data, round, keep) {
  const entries=round?.entries.slice() || []
  let index=round?.index ?? 0
  const chosen=entries[index]?.chosen ?? -1
  const pins=entries[index]?.pins ?? Array.from(keep,Number)
  if(pins.some(p=>!data.slots?.includes(p)))throw Error("保留位置缺失")
  entries[index]={pins,onlyPinned:entries[index]?.onlyPinned??false,cursor:data.cursor,chosen:chosen<data.results.length?chosen:-1}
  if(entries.length>32){entries.shift();index--}
  return {entries,index,slots:data.version===SLOT_VERSION,seen:Math.max(round?.seen||0,data.seen)}
}
export function validatePick(d,source,conditions,session,slots=false) {
  const invalid=()=>{throw new Error('选片结果格式或归属已变化，请重新选择。')}
  if(d?.version!==(slots?SLOT_VERSION:PICK_VERSION)||d.source!==source||d.conditions?.tag!==conditions.tag||d.conditions?.type!==conditions.type
    ||(source==='public'?d.owner_id!==null:session!==`subject:${d.owner_id}`)||!natural(d.count)||!natural(d.seen)||d.seen>d.count
    ||!Array.isArray(d.results)||d.results.length>3||d.results.length> d.seen||d.count>0&&!d.results.length
    ||d.count===0&&d.results.length||!token(d.cursor)||!(d.next===null||token(d.next))
    ||Boolean(d.next)!==(d.seen<d.count)||!Array.isArray(d.filters?.tags)||!d.filters.tags.every(t=>typeof t==='string')
    ||!Array.isArray(d.filters.types)||!d.filters.types.every(t=>typeof t==='string')||d.policy?.writes!==false||d.policy.personalized!==false)invalid()
  if(slots&&(!natural(d.group)||!d.group||d.remaining!==d.count-d.seen
    ||!Array.isArray(d.slots)||d.slots.length!==d.results.length||d.remaining>0&&d.slots.length!==3
    ||d.slots.some((n,i)=>![1,2,3].includes(n)||i>0&&n<=d.slots[i-1])))invalid()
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
  const read=async(source,conditions,cursor='',round=null,slots=round?.slots??false,keep='',progress='')=>{
    if(!alive||getSession()!==owner||source==='mine'&&owner==='anonymous')return false
    const id=++serial;abort?.abort();abort=new AbortController()
    last={source,conditions:{...conditions},cursor,round,slots,keep,progress}
    const previous=keep?state.data:null
    emit({status:'loading',data:previous,round:previous?state.round:null,swapping:keep,swapError:'',error:'',conflict:false,expired:false})
    try{
      const {data}=await client.get('quick-pick/'+(slots?'v2/':'')+(source==='mine'?'mine/':''),{params:{...conditions,...(keep?{keep}:{}),...(progress?{progress}:{}),...(cursor?{cursor}:{})},signal:abort.signal,optionalAuth:source==='public',connectionRetry:false})
      if(!current(id))return false
      validatePick(data,source,conditions,owner,slots)
      if(previous){
        const expected=Math.min(3-keep.length,previous.count-round.seen)
        const mismatch=Array.from(keep,Number).some(slot=>
          previous.results[previous.slots.indexOf(slot)]?.key!==data.results[data.slots.indexOf(slot)]?.key)
        if(mismatch||data.count!==previous.count||data.seen!==round.seen+expected||
          data.results.length!==keep.length+expected)throw Error('换组位置或进度异常')
      }
      const accepted=acceptGroup(data,round,keep)
      emit({status:'ready',data,swapping:'',error:'',round:accepted})
      remember(data,accepted)
      return true
    }catch(error){
      if(!current(id))return false
      const conflict=error?.response?.status===409,expired=error?.response?.status===401
      const status=error?.response?.status
      if(previous&&(!status||status===429||status>=500)){
        emit({status:'ready',swapping:'',swapError:'换组未完成，已保留原组。'})
        return false
      }
      emit({status:'error',swapping:'',data:null,round:null,failed:{source,conditions},conflict,expired,
        error:expired?'登录已过期，请重新登录后查看自己的想看。':conflict?'候选范围已变化或本次选片已过期，请重新选片。':'这次选片暂未完成，请重试，条件已保留。'})
      return false
    }
  }
  function updateEntry(patch){
    const {data,round}=state
    if(!alive||!data||state.status!=='ready'||owner!==getSession())return false
    const updated={...round,entries:round.entries.map((entry,i)=>i===round.index?{...entry,...patch}:entry)}
    emit({round:updated,swapError:''})
    remember(data,updated)
    return true
  }
  return {subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,read,
    continueFromHere(){
      const {data,round,status}=state
      if(status!=='ready'||!round?.slots||round.index===round.entries.length-1||round.seen>=data.count)return false
      const {pins,chosen}=round.entries[round.index]
      if(chosen!==-1||!pins.length||pins.length===3)return false
      // Append after the newest signed position, retaining every intervening group.
      return read(data.source,data.conditions,data.cursor,{...round,index:round.entries.length},
        true,pins.join(''),round.entries.at(-1).cursor)
    },
    move(step){
      const {data,round}=state
      if(state.status!=='ready'||!data||![-1,1].includes(step))return false
      const index=round.index+step
      if(index===round.entries.length&&data.next&&round.slots){
        const pins=round.entries[round.index].pins
        if(pins.length===3)return false
        if(pins.length)return read(data.source,data.conditions,data.cursor,{...round,index},true,pins.join(''))
      }
      const cursor=round.entries[index]?.cursor || (step===1 && data.next)
      if(!cursor)return false
      return read(data.source,data.conditions,cursor,{...round,index})
    },
    pin(slot){
      const {data,round}=state
      if(!round?.slots||slot!==null&&!data.slots.includes(slot))return false
      const {pins,chosen}=round.entries[round.index]
      if(chosen!==-1)return false
      return updateEntry({pins:slot===null?[]:pins.includes(slot)?pins.filter(p=>p!==slot):[...pins,slot].sort(),onlyPinned:false})
    },
    scope(onlyPinned){
      const entry=state.round?.entries[state.round.index]
      if(typeof onlyPinned!=='boolean'||!entry?.pins.length||entry.pins.length===state.data.results.length||entry.chosen!==-1)return false
      return updateEntry({onlyPinned})
    },
    decide(cancel=false){
      const {data,round}=state
      if(state.status!=='ready'||!data?.results.length||owner!==getSession()||!alive)return
      const {entries,index}=round
      const entry=entries[index]
      const eligible=data.results.map((_,i)=>i).filter(i=>!entry.onlyPinned||entry.pins.includes(data.slots[i]))
      updateEntry({chosen:cancel?-1:eligible[decidePick(eligible.length,eligible.indexOf(entry.chosen))]})
    },
    retry:()=>last&&!state.conflict&&!state.expired&&!state.swapping&&(state.status!=='ready'||state.swapError)?read(last.source,last.conditions,last.cursor,last.round,last.slots,last.keep,last.progress):false,
    activate(){alive=true},dispose(){alive=false;serial++;abort?.abort();state={status:'idle',data:null,error:'',conflict:false};listeners.clear()}}
}
