import test from 'node:test'
import assert from 'node:assert/strict'
import {adjacentSeason,currentSeason,seasonOptions,validateSeason,observedTime,seasonAiringSummary} from '../src/utils/season.js'
import {discoveryReturn} from '../src/utils/discovery.js'

test('quarter boundaries use Shanghai and preserve explicit year choices',()=>{
 assert.deepEqual(currentSeason(new Date('2026-12-31T16:30:00Z')),{year:2027,quarter:1,day:5})
 assert.deepEqual(adjacentSeason(2026,10,1),{year:2027,quarter:1})
 assert.deepEqual(adjacentSeason(2027,1,-1),{year:2026,quarter:10})
 assert.equal(adjacentSeason(9999,10,1),null)
 assert.equal(seasonOptions(new URLSearchParams('year=2001&quarter=4')).year,2001)
 assert.equal(discoveryReturn({pathname:'/season',search:'?view=week&day=1'}),'/season?view=week&day=1')
 assert.equal(discoveryReturn({pathname:'/season/evil',search:''}),'/discover')
})

const now=Date.parse('2026-12-06T12:00:00Z')
const source={status:'fresh',observed_at:'2026-12-06T12:00:00Z',revision:1,timezone:'Asia/Shanghai',max_age_hours:24}
const scheduled={bangumi_id:100,title:'测试',original:'テスト',season:'2026-10',type:'TV',cover:'',href:'/discover/100',tags:[],score:null,
 source_weekday:7,broadcast_time:null,broadcast_time_zone:null,
 airing:{status:'scheduled',event:{episode:8,start:'2026-12-06T16:25:00Z',channel_name:'TOKYO MX'},href:'/discover/100'}}
test('season cards convert source instants across midnight and downgrade aged labels without polling',()=>{
 const text=seasonAiringSummary(scheduled,source,now)
 assert.match(text.label,/下集 第 8 集/)
 assert.match(text.label,/12\/7.*周一.*00:25/)
 assert.match(text.detail,/北京时间/)
 assert.match(seasonAiringSummary(scheduled,source,now+5*3600000).label,/已公布排程/)
 assert.match(seasonAiringSummary(scheduled,source,now+25*3600000).label,/上次排程参考/)
 for(const [status,label] of [['conflict','冲突'],['cancelled','撤销'],['unobserved','未再收录'],['no_upcoming','暂无']]) {
   const value=seasonAiringSummary({...scheduled,airing:{...scheduled.airing,status,event:null}},source,now)
   assert.ok(value.label.includes(label))
   assert.doesNotMatch(value.label,/下集/)
 }
})
test('only explicit validated episode summaries can supply exact times',()=>{
 const data={version:'public-season.c2.v1',results:[scheduled],reference_results:[],count:1,reference_count:0,page:1,pages:1,snapshot:'signed',days:Array.from({length:7},(_,i)=>({weekday:i+1,count:0})),
  calendar:{status:'missing',precise_times:false,available_for_selection:false,source_url:'https://api.bgm.tv/calendar'},reference_confirmed_ongoing:false,options:{year:2026,quarter:10,view:'season'},filters:{tags:[]},airing:source}
 assert.equal(validateSeason(data),data)
 assert.throws(()=>validateSeason({...data,airing:{...source,status:'stale'}}))
 assert.throws(()=>validateSeason({...data,results:[{...scheduled,airing:{...scheduled.airing,href:'https://outside.test'}}]}))
 assert.throws(()=>validateSeason({...data,results:[{...scheduled,airing:{...scheduled.airing,event:{...scheduled.airing.event,start:'2026-12-06T16:25:00'}}}]}))
 assert.throws(()=>validateSeason({...data,results:[{...scheduled,airing:{...scheduled.airing,status:'conflict'}}]}))
})
test('weekday-only contracts cannot quietly acquire guessed times or unordered days',()=>{
 const data={version:'public-season.c2.v1',results:[],reference_results:[],count:0,reference_count:0,page:1,pages:1,snapshot:'signed',days:Array.from({length:7},(_,i)=>({weekday:i+1,count:0})),
  calendar:{status:'missing',precise_times:false,available_for_selection:false,source_url:'https://api.bgm.tv/calendar'},reference_confirmed_ongoing:false,options:{year:2026,quarter:10,view:'season'},filters:{tags:[]}}
 assert.equal(validateSeason(data),data)
 const privateData={...data,owner_id:7,journal_scope:'active',options:{...data.options,mine:'active'}}
 assert.equal(validateSeason(privateData,{session:'subject:7',mine:'active'}),privateData)
 assert.throws(()=>validateSeason(privateData,{session:'subject:8',mine:'active'}))
 assert.throws(()=>validateSeason(privateData))
 assert.throws(()=>validateSeason(data,{session:'subject:7',mine:'active'}))
 assert.throws(()=>validateSeason({...data,days:data.days.slice().reverse()}))
 assert.throws(()=>validateSeason({...data,calendar:{...data.calendar,precise_times:true}}))
 assert.equal(observedTime('invalid'),'尚未取得来源')
})
