import test from 'node:test'
import assert from 'node:assert/strict'
import {broadcastTimeline,airingWeek,airingOptions,airingTime,civilDay,shiftDay,validDay,validateAiring} from '../src/utils/airing.js'

test('放送索引按所选时区的自然周跨年和跨月',()=>{
  assert.deepEqual(airingWeek('2027-01-03'),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'])
  const instant = new Date('2026-12-13T15:30:00Z')
  assert.equal(airingWeek(civilDay(instant,'Asia/Tokyo'))[0],'2026-12-14')
  assert.equal(airingWeek(civilDay(instant,'Asia/Shanghai'))[0],'2026-12-07')
})
import {discoveryReturn} from '../src/utils/discovery.js'

const item={bangumi_id:100,title:'测试作品',original:'テスト',season:'2026-10',type:'TV',cover:'',href:'/discover/100',tags:[],score:null}
const response=()=>({version:'public-airing.f2.v1',options:{tz:'Asia/Shanghai'},today:'2026-12-06',period_start:'2026-12-07',period_end:'2026-12-08',
  source:{status:'fresh',precise_ready:true},count:1,page:1,pages:1,reference_count:0,reference_page:1,reference_pages:1,snapshot:'token',filters:{tags:[]},references:[],
  results:[{kind:'broadcast',key:'airing:100:8',date:'2026-12-07',episode:8,state:'scheduled',start:'2026-12-06T16:25:00Z',end:'2026-12-06T16:55:00Z',changed:true,item,
    channels:[{name:'TOKYO MX',start:'2026-12-06T16:25:00Z',source_url:'https://cal.syoboi.jp/tid/10/time?Filter=1#1'}]}]})

test('时间线只定位今天首条未来确认排程，同刻条目同时转为已到预计时间',()=>{
  const data=response(), start=Date.parse(data.results[0].start)
  data.source.observed_at=new Date(start-60000).toISOString()
  const first=data.results[0]
  data.results=['conflict','cancelled','reference','scheduled','scheduled'].map((state,i)=>({...first,key:String(i),state}))
  assert.equal(broadcastTimeline(data,start-1).nextKey,'3')
  const at=broadcastTimeline(data,start)
  assert.equal(at.nextKey,undefined)
  assert.deepEqual(data.results.map(at.stateFor),['conflict','cancelled','reference','elapsed','elapsed'])
  assert.equal(data.results[3].state,'scheduled')
})

test('时间线跨时区、来源过期和采集窗口结束时不误标下一集',()=>{
  const data=response(), now=Date.parse('2026-12-06T15:55:00Z')
  data.source.observed_at=new Date(now).toISOString()
  assert.equal(broadcastTimeline(data,now).nextKey,undefined)
  data.options.tz='Asia/Tokyo'
  assert.equal(broadcastTimeline(data,now).nextKey,'airing:100:8')
  data.source.window=['2026-12-05T00:00:00Z',new Date(now).toISOString()]
  assert.equal(broadcastTimeline(data,now).nextKey,undefined)
  delete data.source.window
  data.source.observed_at=new Date(now-86400001).toISOString()
  const stale=broadcastTimeline(data,now)
  assert.equal(stale.source.status,'stale')
  assert.equal(stale.stateFor(data.results[0]),'reference')
  assert.equal(stale.nextKey,undefined)
})

test('civil days convert timestamps but never shift all-day plan dates',()=>{
  const at=new Date('2026-12-06T15:25:00Z')
  assert.equal(civilDay(at,'Asia/Shanghai'),'2026-12-06');assert.equal(civilDay(at,'Asia/Tokyo'),'2026-12-07')
  assert.equal(airingTime(at,'Asia/Tokyo'),'00:25');assert.equal(shiftDay('2026-12-31',1),'2027-01-01')
  assert.equal(validDay('2026-02-30'),false);assert.equal(validDay('2024-02-29'),true)
})
test('legacy future-quarter links keep that quarter instead of showing today',()=>{
  const opts=airingOptions(new URLSearchParams('year=2027&quarter=1'))
  assert.equal(opts.date,'2027-01-01');assert.equal(opts.span,'week')
  assert.equal(airingOptions(new URLSearchParams('tz=evil&date=bad')).tz,'Asia/Shanghai')
})
test('public schedule rejects private owner and record identifiers',()=>{
  assert.equal(validateAiring(response()).count,1)
  assert.throws(()=>validateAiring({...response(),owner_id:7}))
  const data=response();data.results[0].record_id=3;assert.throws(()=>validateAiring(data))
})
test('private schedules reject another owner and unbound record links',()=>{
  const data=response();data.owner_id=7;data.plan_coverage={};data.results[0].record_id=3
  assert.equal(validateAiring(data,{privateView:true,session:'subject:7'}),data)
  assert.throws(()=>validateAiring(data,{privateView:true,session:'subject:8'}))
  data.results[0].record_id=0;assert.throws(()=>validateAiring(data,{privateView:true,session:'subject:7'}))
})
test('stale observations and source conflicts cannot masquerade as scheduled exact episodes',()=>{
  const data=response();data.source={status:'stale',precise_ready:false}
  assert.throws(()=>validateAiring(data));data.results[0].state='reference';assert.equal(validateAiring(data),data)
  data.results[0].state='scheduled';data.source={status:'fresh',precise_ready:true};data.results[0].start=null
  assert.throws(()=>validateAiring(data))
})
test('private all-day plans remain distinct from source episodes',()=>{
  const data=response();data.owner_id=7;data.results=[{kind:'plan',key:'plan:3',record_id:3,title:'私人安排',all_day:true,date:'2026-12-07'}]
  assert.equal(validateAiring(data,{privateView:true,session:'subject:7'}).results[0].all_day,true)
  assert.throws(()=>validateAiring(data))
})
test('unobserved source entries remain references without guessed timestamps',()=>{
  const data=response();data.references=[{item,precision:'unobserved',platforms:[]}];data.reference_count=1
  assert.equal(validateAiring(data).references[0].precision,'unobserved')
  data.results[0].channels[0].source_url='javascript:alert(1)';assert.throws(()=>validateAiring(data))
})
test('detail return allows the home and explicit private-calendar entry only',()=>{
  assert.equal(discoveryReturn({pathname:'/dashboard',search:'?calendar=1&date=2026-12-07'}),'/dashboard?calendar=1&date=2026-12-07')
  assert.equal(discoveryReturn({pathname:'/',search:''}),'/')
  assert.equal(discoveryReturn({pathname:'/dashboard',search:''}),'/discover')
})
