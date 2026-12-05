export const CALENDAR_API = 'watch-plans/calendar/'
const natural = n => Number.isSafeInteger(n) && n >= 0
const scopeValid = s => ['active', 'high'].includes(s)
export const calendarFeedPath = p => typeof p === 'string' && /^\/api\/watch-plans\/calendar\/feed\/[A-Za-z0-9_-]{43}\.ics$/.test(p)
const rowValid = r => r && natural(r.record_id) && r.record_id > 0 && typeof r.title === 'string' && r.title.length <= 200 && typeof r.planned_for === 'string' && [1,2,3].includes(r.priority)
export function validCalendar(data, session) {
  const c = data?.precision_counts
  return Boolean(data?.version === 'journal.plan-calendar.e1.v1' && natural(data.owner_id) && data.owner_id > 0
    && (!session.startsWith('subject:') || session === `subject:${data.owner_id}`)
    && natural(data.revision) && natural(data.queue_version) && scopeValid(data.preview_scope)
    && ['none','active','paused','revoked'].includes(data.subscription?.state) && scopeValid(data.subscription.scope)
    && natural(data.total_active) && natural(data.selected_count) && data.selected_count <= data.total_active
    && c && ['day','month','year','undated','invalid'].every(k=>natural(c[k]))
    && Object.values(c).reduce((a,b)=>a+b,0) === data.selected_count && data.count === c.day
    && data.page_size === 20 && natural(data.page) && data.page > 0 && data.pages === Math.max(1,Math.ceil(data.count/20)) && data.page <= data.pages
    && Array.isArray(data.results) && data.results.length === Math.min(20,Math.max(0,data.count-(data.page-1)*20))
    && data.results.every(r=>rowValid(r) && /^\d{4}-\d{2}-\d{2}$/.test(r.planned_for))
    && new Set(data.results.map(r=>r.record_id)).size === data.results.length
    && Array.isArray(data.missing_dates) && data.missing_dates.length <= 5 && data.missing_dates.every(rowValid)
    && (data.feed_path === null || calendarFeedPath(data.feed_path)) && typeof data.replayed === 'boolean'
    && data.policy?.all_day === true && data.policy.notes_included === false && data.policy.cancellation_days === 30)
}
export function calendarFeedURL(path, baseURL, location) {
  if (!calendarFeedPath(path)) throw new Error('订阅链接格式不正确，请重新读取设置。')
  const api = new URL(baseURL || '/api/', location)
  if (!['http:','https:'].includes(api.protocol) || api.username || api.password) throw new Error('日历服务地址不可用。')
  return new URL(path, api.origin).href
}
export const calendarError = error => {
  if (error?.response?.status === 409) return '计划或订阅已在别处修改，请重新读取并核对。'
  if (error?.response?.status === 503) return '计划数量超出日历处理范围，请选择“仅优先看”或整理计划后重试。'
  return '日历服务暂未响应，请重试。'
}

// No URLs or credentials leave this in-memory controller. Retrying a lost POST
// uses its original UUID/body; a new action cannot overtake an uncertain write.
export function createCalendarController({ client, getSession, uuid = () => crypto.randomUUID() }) {
  const owner = getSession(), listeners = new Set()
  let alive = true, serial = 0, abort, state = { data:null, status:'idle', error:'', pending:null, notice:'' }
  const emit = patch => { state={...state,...patch}; listeners.forEach(fn=>fn()) }
  const current = id => alive && serial === id && owner !== 'anonymous' && getSession() === owner
  const read = async (scope = state.data?.preview_scope || 'active', page = 1) => {
    if (!alive || state.status === 'saving' || state.pending) return false
    const id=++serial; abort?.abort(); abort=new AbortController(); emit({status:'loading',error:''})
    try {
      const {data}=await client.get(CALENDAR_API,{params:{scope,page},signal:abort.signal})
      if (!current(id)) return false
      if (!validCalendar(data,owner) || data.preview_scope!==scope || data.page!==page || data.feed_path!==null) throw new Error('invalid')
      emit({data,status:'ready',error:''}); return true
    } catch (error) { if(current(id)) emit({status:'error',error:calendarError(error)}); return false }
  }
  return {
    subscribe(fn) { listeners.add(fn); return ()=>listeners.delete(fn) }, getSnapshot:()=>state,
    activate() { alive=true },
    dispose() { alive=false; serial++; abort?.abort(); state={data:null,status:'idle',error:'',pending:null,notice:''}; listeners.clear() },
    read,
    async submit(action, fields = {}, retry = false) {
      if (!alive || getSession()!==owner || state.status==='saving' || (!retry && (state.pending || state.status!=='ready'))) return false
      const body = retry ? state.pending : { action, revision:state.data.revision, queue_version:state.data.queue_version, operation_id:uuid(), ...fields }
      if (!body) return false
      const id=++serial; abort?.abort(); abort=new AbortController(); emit({status:'saving',error:'',pending:body,notice:''})
      try {
        const {data}=await client.post(CALENDAR_API,body,{signal:abort.signal})
        if (!current(id)) return false
        if (!validCalendar(data,owner)) throw new Error('invalid')
        emit({data,status:'ready',pending:null,notice:data.replayed && ['create','rotate'].includes(body.action) ? '设置已保存。专属链接仅在首次成功响应时显示；如未保存，请重新生成链接。' : '订阅设置已保存。日历应用会按自己的刷新周期更新。'})
        return true
      } catch(error) {
        if (current(id)) {
          const known = [400,401,403,404,409,503].includes(error?.response?.status)
          emit({status:'error',pending:known?null:body,error:known?calendarError(error):'保存结果尚未确认，请使用原操作重试；不要重复创建订阅。'})
        }
        return false
      }
    },
  }
}
