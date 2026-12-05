import test from 'node:test'
import assert from 'node:assert/strict'
import {adjacentSeason,currentSeason,seasonOptions,validateSeason,observedTime} from '../src/utils/season.js'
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
