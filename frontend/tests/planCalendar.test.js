import test from 'node:test'
import assert from 'node:assert/strict'
import {validCalendar,calendarFeedURL,createCalendarController} from '../src/utils/planCalendar.js'
const fixture=()=>({version:'journal.plan-calendar.e1.v1',owner_id:7,revision:0,queue_version:1,preview_scope:'active',subscription:{state:'none',scope:'active',changed_at:null},total_active:4,selected_count:4,precision_counts:{day:1,month:1,year:1,undated:1,invalid:0},count:1,page:1,pages:1,page_size:20,results:[{record_id:10,title:'测试作品',planned_for:'2030-02-03',priority:1}],missing_dates:[{record_id:11,title:'日期未定',planned_for:'',priority:2}],feed_path:null,replayed:false,policy:{all_day:true,notes_included:false,cancellation_days:30}})
const session=()=> 'subject:7'
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return{promise,resolve}}
test('calendar response rejects foreign owner, incomplete counts, wrong pages and secret injection',()=>{
  const d=fixture();assert.ok(validCalendar(d,session()))
  for(const patch of [{owner_id:8},{count:2},{selected_count:5},{page:2},{feed_path:'https://evil.test/token'},{results:[]},{policy:{all_day:false,notes_included:true,cancellation_days:30}}])assert.equal(validCalendar({...d,...patch},session()),false)
})
test('calendar URL uses configured API origin and only the fixed bearer path',()=>{
  const path='/api/watch-plans/calendar/feed/'+'a'.repeat(43)+'.ics'
  assert.equal(calendarFeedURL(path,'https://api.example.test/api/','https://site.example.test/dashboard'),'https://api.example.test'+path)
  assert.equal(calendarFeedURL(path,'/api/','https://site.example.test/dashboard'),'https://site.example.test'+path)
  for(const p of ['//evil.test/x',path+'?jwt=secret',path+'/../',path.replace('feed','other')])assert.throws(()=>calendarFeedURL(p,'/api/','https://site.example.test'))
})
test('preview is GET only, scope is checked, and a late account response is discarded',async()=>{
  const pending=defer();let owner='subject:7';let posts=0
  const c=createCalendarController({client:{get:()=>pending.promise,post:()=>{posts++}},getSession:()=>owner})
  const task=c.read();owner='subject:8';pending.resolve({data:fixture()});assert.equal(await task,false);assert.equal(c.getSnapshot().data,null);assert.equal(posts,0);c.dispose()
})
test('out of order preview cannot replace the newer scope',async()=>{
  const first=defer(),second=defer();let calls=0
  const c=createCalendarController({client:{get:()=>++calls===1?first.promise:second.promise},getSession:session})
  const old=c.read('active'),fresh=c.read('high');second.resolve({data:{...fixture(),preview_scope:'high'}});await fresh;first.resolve({data:fixture()});await old
  assert.equal(c.getSnapshot().data.preview_scope,'high');c.dispose()
})
test('uncertain write keeps the original UUID and prevents new writes or reads overtaking it',async()=>{
  const bodies=[];let gets=0
  const c=createCalendarController({client:{get:async()=>{gets++;return{data:fixture()}},post:async(_,body)=>{bodies.push(body);if(bodies.length===1)throw new Error('lost response');return{data:{...fixture(),revision:2,subscription:{state:'active',scope:'active'},replayed:true}}}},getSession:session,uuid:()=> 'stable-uuid'})
  await c.read();assert.equal(await c.submit('create',{scope:'active',acknowledged:true}),false)
  assert.ok(c.getSnapshot().pending);await c.read();await c.submit('create');assert.equal(gets,1);assert.equal(bodies.length,1)
  assert.equal(await c.submit(null,{},true),true);assert.deepEqual(bodies[0],bodies[1]);assert.equal(c.getSnapshot().pending,null);assert.match(c.getSnapshot().notice,/重新生成/);c.dispose();assert.equal(c.getSnapshot().data,null)
})
test('a known version conflict requires rereading before a new operation',async()=>{
  const c=createCalendarController({client:{get:async()=>({data:fixture()}),post:async()=>{throw{response:{status:409}}}},getSession:session})
  await c.read();await c.submit('pause');assert.equal(c.getSnapshot().pending,null);assert.equal(c.getSnapshot().status,'error');assert.equal(await c.submit('pause'),false);assert.equal(await c.read(),true);c.dispose()
})
test('unmount clears secrets and cannot accept the completion of a pending save',async()=>{
  const pending=defer();const c=createCalendarController({client:{get:async()=>({data:fixture()}),post:()=>pending.promise},getSession:session})
  await c.read();const task=c.submit('create',{scope:'active',acknowledged:true});c.dispose();pending.resolve({data:{...fixture(),feed_path:'/api/watch-plans/calendar/feed/'+'a'.repeat(43)+'.ics'}});assert.equal(await task,false);assert.equal(c.getSnapshot().data,null)
})
