import { validateDiscovery } from './discovery.js'

export const SEASON_NAMES = { 1:'冬季',4:'春季',7:'夏季',10:'秋季' }
export const WEEKDAYS = ['星期一','星期二','星期三','星期四','星期五','星期六','星期日']
export const JOURNAL_SCOPES = { '':'全部作品',active:'我的想看／在看',plan:'我的想看',watching:'我的在看',completed:'我的看过',on_hold:'我的搁置' }
export function currentSeason(now = new Date()) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric'}).formatToParts(now)
  const get=type=>Number(parts.find(p=>p.type===type).value)
  const year=get('year'),month=get('month'),date=new Date(Date.UTC(year,month-1,get('day')))
  return {year,quarter:Math.floor((month-1)/3)*3+1,day:date.getUTCDay()||7}
}
export function adjacentSeason(year,quarter,delta) {
  const ordinal=year*4+[1,4,7,10].indexOf(quarter)+delta
  const next={year:Math.floor(ordinal/4),quarter:[1,4,7,10][((ordinal%4)+4)%4]}
  return next.year>=1000&&next.year<=9999?next:null
}
export function seasonOptions(params) {
  const now=currentSeason()
  return {year:/^[1-9]\d{3}$/.test(params.get('year')||'')?Number(params.get('year')):now.year,
    quarter:[1,4,7,10].includes(Number(params.get('quarter')))?Number(params.get('quarter')):now.quarter,
    view:params.get('view')==='week'?'week':'season',day:/^[1-7]$/.test(params.get('day')||'')?Number(params.get('day')):now.day,
    type:params.get('type')||'',tag:params.get('tag')||'',sort:params.get('sort')==='popular'?'popular':'release'}
}
export function validateSeason(data, {session='anonymous',mine=''}={}) {
  const fail=()=>{throw new Error('本季资料格式已变化，请重新读取。')}
  if(data?.version!=='public-season.c2.v1'||!Array.isArray(data.results)||data.results.length>24||!Array.isArray(data.reference_results)||data.reference_results.length>6)fail()
  if(mine ? !Object.hasOwn(JOURNAL_SCOPES,mine)||data.journal_scope!==mine||data.options?.mine!==mine||!Number.isSafeInteger(data.owner_id)||session!==`subject:${data.owner_id}`
    : data.owner_id!==undefined||data.journal_scope!==undefined||data.options?.mine!==undefined)fail()
  for(const rows of [data.results,data.reference_results]) {
    if(new Set(rows.map(r=>r.bangumi_id)).size!==rows.length)fail()
    validateDiscovery({version:'public-discovery.v1',results:rows,next:null,previous:null,filters:{tags:[],types:[]}})
    if(rows.some(r=>(r.source_weekday!==null&&(!Number.isInteger(r.source_weekday)||r.source_weekday<1||r.source_weekday>7))||r.broadcast_time!==null||r.broadcast_time_zone!==null))fail()
    if(data.airing!==undefined)for(const row of rows) {
      const a=row.airing,e=a?.event
      if(!['scheduled','stale','conflict','cancelled','unobserved','no_upcoming','weekday_only','missing'].includes(a?.status)||a.href!==`/discover/${row.bangumi_id}`)fail()
      if(['scheduled','stale'].includes(a.status)) {
        if(!Number.isSafeInteger(e?.episode)||e.episode<1||typeof e.start!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(e.start)||Number.isNaN(Date.parse(e.start))||typeof e.channel_name!=='string'||e.channel_name.length>100)fail()
        if(a.status==='scheduled'&&data.airing.status!=='fresh')fail()
      }else if(e!==null)fail()
    }
  }
  if(![data.count,data.reference_count,data.page,data.pages].every(Number.isSafeInteger)||data.count<0||data.reference_count<0||data.page<1||data.page>data.pages
    ||typeof data.snapshot!=='string'||data.snapshot.length>4096||!Array.isArray(data.days)||data.days.length!==7
    ||data.days.some((d,i)=>d.weekday!==i+1||!Number.isInteger(d.count)||d.count<0)
    ||!['fresh','stale','missing'].includes(data.calendar?.status)||data.calendar.precise_times!==false
    ||typeof data.calendar.available_for_selection!=='boolean'||data.reference_confirmed_ongoing!==false
    ||!Number.isInteger(data.options?.year)||data.options.year<1000||data.options.year>9999||![1,4,7,10].includes(data.options?.quarter)
    ||!['season','week'].includes(data.options.view)||data.calendar.source_url!=='https://api.bgm.tv/calendar'
    ||data.calendar.status==='fresh'&&(!data.calendar.observed_at||Number.isNaN(Date.parse(data.calendar.observed_at)))
    ||data.calendar.available_for_selection&&data.calendar.status!=='fresh'
    ||data.options.view==='week'&&!data.calendar.available_for_selection&&data.results.length>0
    ||!Array.isArray(data.filters?.tags)||!data.filters.tags.every(t=>typeof t==='string'))fail()
  if(data.airing!==undefined&&(!['fresh','stale','missing'].includes(data.airing.status)||data.airing.timezone!=='Asia/Shanghai'||data.airing.max_age_hours!==24
    ||!Number.isSafeInteger(data.airing.revision)||data.airing.revision<0||data.airing.status!=='missing'&&(!data.airing.observed_at||Number.isNaN(Date.parse(data.airing.observed_at)))))fail()
  return data
}
const scheduleFormatter=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
export function seasonAiringSummary(item,source,now=Date.now()) {
  const a=item.airing,e=a?.event
  const fallback=item.source_weekday?`来源${WEEKDAYS[item.source_weekday-1]} · 分集时刻待确认`:'暂未收录分集排程'
  if(!a)return {label:fallback,detail:'',stale:false}
  if(e) {
    const stale=a.status==='stale'||source?.status!=='fresh'||now-Date.parse(source.observed_at)>24*3600000
    const prefix=stale?'上次排程参考':Date.parse(e.start)>now?'下集':'已公布排程'
    const episode=`${prefix} 第 ${e.episode} 集`, time=scheduleFormatter.format(new Date(e.start))
    return {episode,time,channel:e.channel_name,label:`${episode} · ${time}`,
      detail:`日本电视排程 · 北京时间 · ${e.channel_name}`,stale,href:a.href}
  }
  const labels={conflict:'排程存在冲突，待核对',cancelled:'来源已撤销排程，查看调整',unobserved:'本次来源未再收录，待核对',no_upcoming:'近期暂无已公布的新集排程',weekday_only:fallback,missing:fallback}
  return {label:a.status==='conflict'&&a.revision_pending?'来源修订待核对':labels[a.status]||fallback,detail:'',stale:['conflict','cancelled','unobserved'].includes(a.status),href:['conflict','cancelled','unobserved','no_upcoming'].includes(a.status)?a.href:null}
}
export function observedTime(value) {
  const at=value&&new Date(value)
  return at&&!Number.isNaN(at.valueOf())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(at):'尚未取得来源'
}
