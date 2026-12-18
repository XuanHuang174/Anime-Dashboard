import test from 'node:test'
import assert from 'node:assert/strict'
import {decidePick,createPickController,validatePick,pickIntent} from '../src/utils/quickPick.js'
const conditions={tag:'',type:''}
const row={key:'public:1',record_id:null,bangumi_id:1,title:'合成作品',original:'',season:'2020-4',type:'TV',cover:'',href:'/discover/1',tags:['日常'],score:8}
const fixture=()=>({version:'quick-pick.e2.v1',owner_id:null,source:'public',conditions,count:1,seen:1,results:[row],cursor:'signed-cursor',next:null,filters:{tags:['日常'],types:['TV']},policy:{writes:false,personalized:false}})
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}}
test('pick response checks scope, owner, exact links and unique three-work batch',()=>{
  const d=fixture();assert.equal(validatePick(d,'public',conditions,'anonymous'),d)
  for(const patch of [{version:'old'},{source:'mine'},{owner_id:4},{results:[{...row,href:'https://bad.test'}]},{results:[row,row]},{results:[{...row,score:'8'}]},{next:'token'},{seen:2},{policy:{writes:true,personalized:true}}])assert.throws(()=>validatePick({...d,...patch},'public',conditions,'anonymous'))
})
test('own selection accepts local-only records and rejects another account',()=>{
  const d={...fixture(),source:'mine',owner_id:7,results:[{...row,key:'mine:10',record_id:10,bangumi_id:null,href:'/dashboard?record=10',score:null}]}
  assert.equal(validatePick(d,'mine',conditions,'subject:7'),d)
  for(const session of ['anonymous','subject:8'])assert.throws(()=>validatePick(d,'mine',conditions,session))
})
test('selection is idle until requested and uses separate private GET only',async()=>{
  let calls=[];const d={...fixture(),source:'mine',owner_id:7,results:[] ,count:0,seen:0}
  const c=createPickController({client:{get:async(path,opts)=>{calls.push([path,opts]);return{data:d}}},getSession:()=> 'subject:7'})
  assert.equal(c.getSnapshot().status,'idle');assert.equal(calls.length,0);assert.equal(await c.read('mine',conditions),true)
  assert.equal(calls[0][0],'quick-pick/mine/');assert.equal(calls[0][1].optionalAuth,false);c.dispose()
})
test('changing conditions invalidates late results, preserving the newest applied conditions',async()=>{
  const a=deferred(),b=deferred();let calls=0;const c=createPickController({client:{get:()=>++calls===1?a.promise:b.promise},getSession:()=> 'anonymous'})
  const first=c.read('public',conditions),next=c.read('public',{tag:'日常',type:''});b.resolve({data:{...fixture(),conditions:{tag:'日常',type:''}}});await next;a.resolve({data:fixture()});await first
  assert.equal(c.getSnapshot().data.conditions.tag,'日常');c.dispose()
})
test('a failed group retry preserves its original cursor and conditions',async()=>{
  const calls=[];const c=createPickController({client:{get:async(path,opts)=>{calls.push(opts.params);if(calls.length===1)throw Error('network');return{data:fixture()}}},getSession:()=> 'anonymous'})
  await c.read('public',conditions,'original-cursor');assert.equal(c.getSnapshot().data,null);await c.retry();assert.deepEqual(calls[0],calls[1]);c.dispose()
})
test('expired cursor conflict is explicit and does not silently start another group',async()=>{
  let calls=0;const c=createPickController({client:{get:async()=>{calls++;throw{response:{status:409}}}},getSession:()=> 'anonymous'})
  await c.read('public',conditions,'expired');assert.equal(calls,1);assert.equal(c.getSnapshot().conflict,true);assert.equal(c.getSnapshot().data,null);c.dispose()
})
test('account switch or unmount cannot release previous private responses',async()=>{
  let owner='subject:7';const a=deferred();const c=createPickController({client:{get:()=>a.promise},getSession:()=>owner})
  const task=c.read('mine',conditions);owner='subject:8';a.resolve({data:fixture()});assert.equal(await task,false);assert.equal(c.getSnapshot().data,null);c.dispose()
  const b=deferred(),next=createPickController({client:{get:()=>b.promise},getSession:()=> 'anonymous'});const read=next.read('public',conditions);next.dispose();b.resolve({data:fixture()});assert.equal(await read,false);assert.equal(next.getSnapshot().data,null)
})
test('return intent remembers only conditions, group cursor and scroll, with bounded account lifetime',()=>{
  const intent={source:'mine',conditions,cursor:'signed-cursor',y:500};pickIntent('own','subject:7',intent);assert.equal(pickIntent('own','subject:7').y,500)
  assert.equal(pickIntent('own','subject:8'),null);assert.equal(pickIntent('own','subject:7'),null)
  for(let i=0;i<20;i++)pickIntent(String(i),'anonymous',{...intent,source:'public'})
  assert.equal(pickIntent('0','anonymous'),null);assert.equal(pickIntent('19','anonymous').cursor,'signed-cursor')
})

test('decisions handle empty, single and repeated picks without selecting the previous one',()=>{
  assert.equal(decidePick(0),-1)
  assert.equal(decidePick(1,0),0)
  for(const n of [2,3])for(let prev=-1;prev<n;prev++){
    const choices=new Set(Array.from({length:12},(_,i)=>decidePick(n,prev,()=>i/12)))
    assert.equal(choices.size,n-(prev>=0?1:0))
    assert.ok(!choices.has(prev))
  }
})
test('bounded round replays signed groups, keeps position on retry and drops it on restart',async()=>{
  let saved,fail=false
  const calls=[]
  const c=createPickController({getSession:()=> 'anonymous',onIntent:value=>{saved=value},client:{get:async(_,request)=>{
    const cursor=request.params.cursor||'0'
    calls.push(cursor)
    if(fail)throw Error('offline')
    const i=Number(cursor)
    return {data:{...fixture(),count:106,seen:3*i+3,cursor,next:String(i+1),results:[1,2,3].map(id=>({...row,key:'public:'+id,bangumi_id:id,href:'/discover/'+id}))}}
  }}})
  await c.read('public',conditions)
  for(let i=1;i<=34;i++)await c.move(1)
  assert.equal(saved.round.entries.length,32)
  assert.equal(saved.round.entries[0].cursor,'3')
  c.decide()
  const winner=saved.round.entries[31].chosen
  assert.ok(winner>=0&&!JSON.stringify(saved).includes(row.title))
  fail=true
  await c.move(-1)
  assert.equal(c.getSnapshot().data,null)
  fail=false
  await c.retry()
  assert.deepEqual(calls.slice(-2),['33','33'])
  assert.equal(saved.round.seen,105)
  await c.move(1)
  assert.equal(saved.round.entries[saved.round.index].chosen,winner)
  await c.read('public',conditions)
  assert.equal(saved.round.entries.length,1)
  assert.equal(saved.round.entries[0].chosen,-1)
  assert.equal(c.move(-1),false)
})

const batch=(ids,group=1,slots=[1,2,3])=>({...fixture(),version:'quick-pick.g8.v2',slots,group,
  count:4,seen:group===1?3:4,remaining:group===1?1:0,next:group===1?'next':null,cursor:'group'+group,
  results:ids.map(id=>({...row,key:'public:'+id,bangumi_id:id,href:'/discover/'+id}))})
test('signed slots reject ambiguous ordering and invalid counters',()=>{
  const data=batch([1,2,3])
  for(const patch of [{slots:[2,1,3]},{slots:[1,1,3]},{slots:[1,2,4]},{slots:[1,2]},{group:0},{remaining:0}]){
    assert.throws(()=>validatePick({...data,...patch},'public',conditions,'anonymous',true))
  }
})
test('pin all stays local, scoped decision and sparse final slots survive retry and history',async()=>{
  const calls=[]
  let owner='anonymous'
  const c=createPickController({getSession:()=>owner,client:{get:async(path,{params})=>{
    calls.push({path,params})
    if(calls.length===2)throw Error('offline')
    return {data:params.keep||params.cursor==='group2'?batch([4,3],2,[1,3]):batch([1,2,3])}
  }}})
  await c.read('public',conditions,'',null,true)
  const current=()=>{const {entries,index}=c.getSnapshot().round;return entries[index]}
  c.pin(3);c.pin(1);c.pin(2)
  assert.deepEqual(current().pins,[1,2,3])
  assert.equal(c.move(1),false)
  c.pin(null);c.pin(3)
  assert.equal(current().onlyPinned,false)
  c.scope(true);c.decide();assert.equal(current().chosen,2)
  c.decide(true);assert.equal(calls.length,1)
  assert.equal(await c.move(1),false)
  assert.equal(c.getSnapshot().data.cursor,'group1')
  assert.ok(c.getSnapshot().swapError)
  await c.retry()
  assert.deepEqual(calls[1],calls[2])
  assert.deepEqual(calls[1],{path:'quick-pick/v2/',params:{...conditions,cursor:'group1',keep:'3'}})
  assert.deepEqual(current().pins,[3])
  assert.equal(current().onlyPinned,false)
  c.scope(true);c.decide();assert.equal(current().chosen,1)
  c.decide(true)
  await c.move(-1);assert.equal(c.pin(1),true);assert.equal(c.continueFromHere(),false)
  await c.move(1);assert.equal(calls.at(-1).params.keep,undefined)
  assert.equal(current().onlyPinned,true)
  owner='subject:7';assert.equal(c.pin(null),false)
  c.dispose()
})

test('history appends from signed high water mark, keeps earlier groups and blocks competing actions',async()=>{
  const calls=[],pending=deferred()
  const response=(group,ids,seen)=>({data:{...batch(ids,group),count:8,seen,remaining:8-seen,next:seen<8?'group'+(group+1):null}})
  const c=createPickController({getSession:()=> 'anonymous',client:{get:async(path,{params})=>{
    calls.push(params)
    if(params.progress)return pending.promise
    if(params.cursor==='group2')return response(2,[4,5,6],6)
    if(params.cursor==='group3')return response(3,[1,7,8],8)
    return response(1,[1,2,3],3)
  }}})
  await c.read('public',conditions,'',null,true)
  await c.move(1);await c.move(-1)
  c.pin(1)
  const original=c.getSnapshot().data
  const swap=c.continueFromHere()
  assert.deepEqual(calls.at(-1),{...conditions,cursor:'group1',progress:'group2',keep:'1'})
  assert.equal(c.getSnapshot().data,original)
  assert.equal(c.move(1),false)
  assert.equal(c.pin(null),false)
  assert.equal(c.continueFromHere(),false)
  pending.resolve(response(3,[1,7,8],8))
  assert.equal(await swap,true)
  assert.deepEqual(c.getSnapshot().round.entries.map(e=>e.cursor),['group1','group2','group3'])
  await c.move(-1);assert.equal(c.getSnapshot().data.group,2)
  await c.move(1);assert.equal(c.getSnapshot().data.group,3)
  assert.equal(c.getSnapshot().round.seen,8)
  c.dispose()
})
test('mismatched replacement keeps the original, conflict clears it and prevents retry',async()=>{
  let conflict=false
  const c=createPickController({getSession:()=> 'anonymous',client:{get:async(path,{params})=>{
    if(conflict)throw {response:{status:409}}
    return {data:params.keep?batch([4,2],2,[1,3]):batch([1,2,3])}
  }}})
  await c.read('public',conditions,'',null,true)
  c.pin(3)
  assert.equal(await c.move(1),false)
  assert.equal(c.getSnapshot().data.group,1)
  conflict=true
  await c.retry()
  assert.equal(c.getSnapshot().data,null)
  assert.equal(c.retry(),false)
  c.dispose()
})

test('decision scope is explicit, local and reset on edits; rerolls stay among pins',async()=>{
  let reads=0
  const c=createPickController({getSession:()=> 'anonymous',client:{get:async()=>{
    reads++;return {data:batch([1,2,3])}
  }}})
  const entry=()=>c.getSnapshot().round.entries[0]
  await c.read('public',conditions,'',null,true)
  assert.equal(c.scope(true),false)
  c.pin(1);c.pin(3)
  assert.equal(c.scope('true'),false)
  assert.equal(c.scope(true),true)
  c.decide()
  const first=entry().chosen
  assert.equal(c.scope(false),false)
  assert.equal(c.pin(2),false)
  c.decide()
  assert.deepEqual([first,entry().chosen].sort(),[0,2])
  c.decide(true)
  assert.equal(entry().onlyPinned,true)
  c.pin(2)
  assert.equal(entry().onlyPinned,false)
  assert.equal(c.scope(true),false)
  c.pin(null)
  assert.equal(c.scope(true),false)
  assert.equal(reads,1)
  c.dispose()
})
test('no duplicate pending replacement; expired login clears results and prevents replay',async()=>{
  const pending=deferred()
  let reads=0
  const c=createPickController({getSession:()=> 'subject:7',client:{get:async()=>{
    if(++reads===1)return {data:batch([1,2,3])}
    await pending.promise
    throw {response:{status:401}}
  }}})
  await c.read('public',conditions,'',null,true)
  c.pin(1)
  const swapping=c.move(1)
  assert.equal(c.retry(),false)
  pending.resolve()
  assert.equal(await swapping,false)
  assert.equal(c.getSnapshot().data,null)
  assert.equal(c.getSnapshot().round,null)
  assert.equal(c.retry(),false)
  assert.equal(reads,2)
  c.dispose()
})
