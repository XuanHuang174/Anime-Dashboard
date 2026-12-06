export const AIRING_CALENDAR_API='airing/calendar/'
export const airingCalendarPath=p=>typeof p==='string'&&/^\/api\/airing\/calendar\/feed\/[A-Za-z0-9_-]{43}\.ics$/.test(p)
const natural=v=>Number.isSafeInteger(v)&&v>=0
const ids=v=>Array.isArray(v)&&v.length<=200&&v.every(i=>natural(i)&&i>0)&&new Set(v).size===v.length
export const validChoice=v=>v&&['watching','active','selected'].includes(v.scope)&&ids(v.ids)&&[-1,0,5,15,30].includes(v.reminder)&&(v.scope==='selected'||v.ids.length===0)
export function validAiringCalendar(d,owner){
  return Boolean(d?.version==='journal.airing-calendar.f3.v1'&&natural(d.owner_id)&&d.owner_id>0&&(!owner.startsWith('subject:')||owner===`subject:${d.owner_id}`)
    &&natural(d.revision)&&/^[a-f0-9]{64}$/.test(d.fingerprint)&&validChoice(d.choice)&&validChoice(d.subscription)
    &&['none','revoked','active','paused'].includes(d.subscription.state)&&['fresh','stale','missing'].includes(d.source?.status)
    &&typeof d.source.precise_ready==='boolean'&&natural(d.count)&&d.count<=5000&&natural(d.selected_count)&&typeof d.needs_sync==='boolean'
    &&(d.source.precise_ready||d.count===0)&&Array.isArray(d.results)&&d.results.length===Math.min(d.count,20)&&d.results.every(r=>natural(r.id)&&r.id>0&&natural(r.episode)&&r.episode>0&&typeof r.title==='string'&&r.title.length<=200&&typeof r.channel==='string'&&Number.isFinite(Date.parse(r.start))&&Date.parse(r.end)>Date.parse(r.start))
    &&Array.isArray(d.candidates)&&d.candidates.length<=1000&&new Set(d.candidates.map(r=>r?.id)).size===d.candidates.length&&d.candidates.every(r=>natural(r.id)&&r.id>0&&typeof r.title==='string'&&r.title.length<=200)
    &&(d.feed_path===null||airingCalendarPath(d.feed_path))&&typeof d.replayed==='boolean'&&d.policy?.cancellation_days===30&&d.policy.private_notes===false)
}
export function airingFeedURL(path,baseURL,location){
  if(!airingCalendarPath(path))throw new Error('invalid feed')
  const api=new URL(baseURL||'/api/',location)
  if(!['http:','https:'].includes(api.protocol)||api.username||api.password)throw new Error('invalid origin')
  return new URL(path,api.origin).href
}
export const choiceParams=choice=>({scope:choice.scope,ids:choice.ids.join(','),reminder:choice.reminder})
const errorText=e=>e?.response?.status===409?'放送来源、观看范围或设置已变化，请重新预览。':e?.response?.status===503?'分集来源或订阅账本尚未就绪，请稍后重新核对。':'放送日历暂未响应，请重试。'
export function createAiringCalendarController({client,getSession,uuid=()=>crypto.randomUUID()}){
  const owner=getSession(),listeners=new Set()
  let alive=true,serial=0,abort,state={status:'idle',data:null,error:'',pending:null,notice:''}
  const emit=patch=>{state={...state,...patch};listeners.forEach(f=>f())}
  const current=id=>alive&&serial===id&&owner!=='anonymous'&&getSession()===owner
  return {
    subscribe(f){listeners.add(f);return()=>listeners.delete(f)},getSnapshot:()=>state,
    activate(){alive=true},dispose(){alive=false;serial++;abort?.abort();state={status:'idle',data:null,error:'',pending:null,notice:''};listeners.clear()},
    async read(choice){
      if(!alive||state.status==='saving'||state.pending)return false
      const id=++serial;abort?.abort();abort=new AbortController();emit({status:'loading',error:''})
      try{
        const {data}=await client.get(AIRING_CALENDAR_API,{params:choice?choiceParams(choice):{},signal:abort.signal})
        if(!current(id))return false
        if(!validAiringCalendar(data,owner)||data.feed_path!==null||choice&&JSON.stringify(choice)!==JSON.stringify(data.choice))throw new Error('invalid')
        emit({status:'ready',data});return true
      }catch(e){if(current(id))emit({status:'error',error:errorText(e)});return false}
    },
    async submit(action,fields={},retry=false){
      if(!alive||getSession()!==owner||state.status==='saving'||!retry&&(state.pending||state.status!=='ready'))return false
      const body=retry?state.pending:{action,revision:state.data.revision,operation_id:uuid(),...fields}
      if(!body)return false
      const id=++serial;abort?.abort();abort=new AbortController();emit({status:'saving',pending:body,error:'',notice:''})
      try{
        const {data}=await client.post(AIRING_CALENDAR_API,body,{signal:abort.signal})
        if(!current(id))return false
        if(!validAiringCalendar(data,owner)||data.feed_path&&(data.replayed||!['create','rotate'].includes(body.action)))throw new Error('invalid')
        emit({status:'ready',data,pending:null,notice:data.replayed&&['create','rotate'].includes(body.action)?'操作已保存。链接仅首次成功时显示，未保存可重新生成。':'订阅设置已保存；日历应用按自己的刷新周期更新。'});return true
      }catch(e){if(current(id)){const known=[400,401,403,404,409,503].includes(e?.response?.status);emit({status:'error',pending:known?null:body,error:known?errorText(e):'保存结果未确认，请使用原操作重试。'})}return false}
    },
  }
}
