import {validateDiscovery} from './discovery.js'
export const AIRING_STATES={scheduled:'预计放送',elapsed:'已到预计放送时间',reference:'上次排程参考',cancelled:'来源已撤销',conflict:'排程待核对'}
export const AIRING_ZONES={'Asia/Shanghai':'北京时间','Asia/Tokyo':'日本时间'}
// Time can advance while a schedule is open. Only downgrade the server's
// confidence, never promote a reference, cancellation or conflict.
export function broadcastTimeline(data, now) {
  if (!data) return null
  const {source, results} = data
  const age = now - Date.parse(source.observed_at)
  const inWindow = !source.window ||
    (Date.parse(source.window[0]) <= now && now < Date.parse(source.window[1]))
  const precise = source.precise_ready && source.status === 'fresh' &&
    age >= -300000 && age <= 86400000 && inWindow
  const today = civilDay(new Date(now), data.options.tz)
  const stateFor = row => {
    if (!['scheduled','elapsed'].includes(row.state)) return row.state
    if (!precise) return 'reference'
    return Date.parse(row.start) <= now ? 'elapsed' : row.state
  }
  const next = results.find(row => row.date === today && stateFor(row) === 'scheduled')
  return {
    today, stateFor, nextKey:next?.key,
    source: !precise && source.status === 'fresh'
      ? {...source, status:'stale', precise_ready:false} : source
  }
}
export function civilDay(value=new Date(),tz='Asia/Shanghai'){
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value)
  return ['year','month','day'].map(k=>p.find(v=>v.type===k).value).join('-')
}
export function validDay(value){return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value}
export function shiftDay(value,n){if(!validDay(value))return civilDay();const d=new Date(value+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
export function airingWeek(date) {
  const offset = (new Date(date+'T00:00:00Z').getUTCDay()+6)%7
  return Array.from({length:7},(_,i)=>shiftDay(date,i-offset))
}
export function focusedAiringDate(opts,params) {
  const focus = params.get('focusDay')
  return focus && opts.span==='week' && airingWeek(opts.date).includes(focus) ? focus : opts.date
}
export const airingTime=(value,tz)=>value?new Intl.DateTimeFormat('zh-CN',{timeZone:tz,hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)):'—'
export function airingOptions(params,privateView=false){
  const tz=Object.hasOwn(AIRING_ZONES,params.get('tz'))?params.get('tz'):'Asia/Shanghai'
  const today=civilDay(new Date(),tz),q=Number(params.get('quarter')),year=params.get('year')
  const legacy=!params.has('date')&&/^[1-9]\d{3}$/.test(year||'')&&[1,4,7,10].includes(q)&&(Number(year)!==Number(today.slice(0,4))||Math.floor((Number(today.slice(5,7))-1)/3)*3+1!==q)
  return {date:validDay(params.get('date'))?params.get('date'):legacy?`${year}-${String(q).padStart(2,'0')}-01`:today,span:params.get('span')==='day'?'day':'week',tz,
    tag:params.get('tag')||'',type:['TV','WEB'].includes(params.get('type'))?params.get('type'):'',
    ...(privateView?{mine:params.get('mine')||'watching',layers:params.get('layers')||'both'}:{})}
}
export function validateAiring(data,{session='anonymous',privateView=false}={}){
  const fail=()=>{throw Error('日程资料格式或账号归属不一致，请重新读取。')},natural=v=>Number.isSafeInteger(v)&&v>=0
  const item=row=>validateDiscovery({version:'public-discovery.v1',results:[row],next:null,previous:null,filters:{tags:[],types:[]}})
  if(data?.version!=='public-airing.f2.v1'||!Array.isArray(data.results)||data.results.length>24||!Array.isArray(data.references)||data.references.length>24
    ||!['fresh','stale','missing'].includes(data.source?.status)||typeof data.source.precise_ready!=='boolean'||data.source.precise_ready&&data.source.status!=='fresh'
    ||!validDay(data.period_start)||!validDay(data.period_end)||!validDay(data.today)||!Object.hasOwn(AIRING_ZONES,data.options?.tz)
    ||!['count','page','pages','reference_count','reference_page','reference_pages'].every(k=>natural(data[k]))||data.page<1||data.page>data.pages||data.reference_page<1||data.reference_page>data.reference_pages
    ||typeof data.snapshot!=='string'||data.snapshot.length>4096||!Array.isArray(data.filters?.tags))fail()
  if(privateView?!natural(data.owner_id)||data.owner_id<1||session!==`subject:${data.owner_id}`:data.owner_id!==undefined||data.plan_coverage!==undefined)fail()
  if(new Set(data.results.map(r=>r.key)).size!==data.results.length)fail()
  for(const row of data.results){
    if(!validDay(row.date)||typeof row.key!=='string')fail()
    if(row.kind==='plan'){
      if(!privateView||!natural(row.record_id)||row.record_id<1||row.key!==`plan:${row.record_id}`||typeof row.title!=='string'||row.all_day!==true)fail()
    }else if(row.kind==='broadcast'){
      item(row.item)
      if(!natural(row.episode)||row.episode<1||row.key!==`airing:${row.item.bangumi_id}:${row.episode}`||!Object.hasOwn(AIRING_STATES,row.state)||typeof row.changed!=='boolean'
        ||row.start!==null&&!Number.isFinite(Date.parse(row.start))||!Array.isArray(row.channels)||row.channels.length>1000
        ||row.channels.some(c=>typeof c.name!=='string'||!Number.isFinite(Date.parse(c.start))||!/^https:\/\/cal\.syoboi\.jp\/tid\/\d+\//.test(c.source_url))
        ||['scheduled','elapsed','reference'].includes(row.state)&&(!row.start||!Number.isFinite(Date.parse(row.end)))
        ||!data.source.precise_ready&&['scheduled','elapsed'].includes(row.state)
        ||privateView&&(!natural(row.record_id)||row.record_id<1)||!privateView&&row.record_id!==undefined)fail()
    }else fail()
  }
  for(const row of data.references){item(row.item);if(!['cycle','weekday','unknown','unobserved','conflict'].includes(row.precision)||!Array.isArray(row.platforms))fail()}
  if(data.next_episode){if(data.next_episode.state!=='scheduled')fail();validateAiring({...data,next_episode:null,results:[data.next_episode]},{privateView,session})}
  return data
}
