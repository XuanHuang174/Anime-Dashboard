import test from 'node:test'
import assert from 'node:assert/strict'
import {validAiringCalendar,airingFeedURL,createAiringCalendarController} from '../src/utils/airingCalendar.js'

const choice={scope:'watching',ids:[],reminder:-1}
const data=()=>({version:'journal.airing-calendar.f3.v1',owner_id:7,revision:0,fingerprint:'a'.repeat(64),choice:{...choice},subscription:{state:'none',...choice},source:{status:'fresh',precise_ready:true},count:1,selected_count:1,needs_sync:false,results:[{id:100,episode:8,title:'测试',channel:'TOKYO MX',start:'2026-12-06T16:25:00Z',end:'2026-12-06T16:55:00Z'}],candidates:[{id:100,title:'测试'}],feed_path:null,replayed:false,policy:{cancellation_days:30,private_notes:false}})
test('episode calendar validates owner, scope, reminder and feed namespace',()=>{
  assert.ok(validAiringCalendar(data(),'subject:7'))
  assert.equal(validAiringCalendar(data(),'subject:8'),false)
  for(const patch of [{choice:{...choice,reminder:1}},{choice:{scope:'selected',ids:[100,100],reminder:-1}},{feed_path:'/api/watch-plans/calendar/feed/'+'a'.repeat(43)+'.ics'},{source:{status:'invented'}}])assert.equal(validAiringCalendar({...data(),...patch},'subject:7'),false)
})
test('episode feed URL cannot substitute an external or plan feed path',()=>{
  assert.equal(airingFeedURL('/api/airing/calendar/feed/'+'a'.repeat(43)+'.ics','/api/','https://journal.example.test/'),'https://journal.example.test/api/airing/calendar/feed/'+'a'.repeat(43)+'.ics')
  assert.throws(()=>airingFeedURL('https://evil.example/feed.ics','/api/','https://journal.example.test/'))
})
test('preview makes no writes and refuses an unsolicited secret',async()=>{
  let writes=0
  const engine=createAiringCalendarController({client:{get:async()=>({data:data()}),post:()=>writes++},getSession:()=> 'subject:7'})
  assert.equal(await engine.read(choice),true);assert.equal(writes,0);assert.equal(engine.getSnapshot().data.feed_path,null)
  const bad=createAiringCalendarController({client:{get:async()=>({data:{...data(),feed_path:'/api/airing/calendar/feed/'+'a'.repeat(43)+'.ics'}})},getSession:()=> 'subject:7'})
  assert.equal(await bad.read(),false)
})
test('uncertain save blocks overtaking and retries exactly the original UUID and body',async()=>{
  const writes=[];let first=true
  const client={get:async()=>({data:data()}),post:async(path,body)=>{writes.push(body);if(first){first=false;throw Error('lost response')}return {data:{...data(),revision:1,replayed:true,subscription:{state:'active',...choice}}}}}
  const engine=createAiringCalendarController({client,getSession:()=> 'subject:7',uuid:()=> 'original-uuid'})
  await engine.read();assert.equal(await engine.submit('create',{...choice,fingerprint:'a'.repeat(64),acknowledged:true}),false)
  assert.equal(await engine.submit('rotate',{acknowledged:true}),false)
  assert.equal(await engine.read(),false)
  assert.equal(await engine.submit(null,{},true),true);assert.deepEqual(writes[0],writes[1]);assert.equal(writes[0].operation_id,'original-uuid')
  assert.match(engine.getSnapshot().notice,/首次/)
})
test('late account responses are discarded and dispose clears secret in memory',async()=>{
  let owner='subject:7',release
  const engine=createAiringCalendarController({client:{get:()=>new Promise(resolve=>{release=resolve})},getSession:()=>owner})
  const pending=engine.read();owner='subject:8';release({data:data()});assert.equal(await pending,false);assert.equal(engine.getSnapshot().data,null)
  engine.dispose();assert.equal(engine.getSnapshot().pending,null)
})
test('known source conflict clears uncertain write but keeps it reviewable',async()=>{
  const engine=createAiringCalendarController({client:{get:async()=>({data:data()}),post:async()=>{throw {response:{status:409}}}},getSession:()=> 'subject:7',uuid:()=> 'id'})
  await engine.read();assert.equal(await engine.submit('pause'),false);assert.equal(engine.getSnapshot().pending,null);assert.match(engine.getSnapshot().error,/重新预览/)
})
test('stale source cannot claim new precise events and ordinary actions cannot disclose a feed',async()=>{
  assert.equal(validAiringCalendar({...data(),source:{status:'stale',precise_ready:false}},'subject:7'),false)
  assert.equal(validAiringCalendar({...data(),count:2},'subject:7'),false)
  const engine=createAiringCalendarController({client:{get:async()=>({data:data()}),post:async()=>({data:{...data(),feed_path:'/api/airing/calendar/feed/'+'a'.repeat(43)+'.ics'}})},getSession:()=> 'subject:7',uuid:()=> 'id'})
  await engine.read();assert.equal(await engine.submit('pause'),false);assert.equal(engine.getSnapshot().data.feed_path,null)
})
