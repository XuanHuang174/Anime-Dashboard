import test from 'node:test'
import assert from 'node:assert/strict'
import {createPosterController,validPosterSummary} from '../src/utils/journalPosters.js'
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
async function idle(engine){for(let n=0;n<100;n++){await new Promise(setImmediate);if(!engine.getSnapshot().busy)return}throw new Error('controller never settled')}
function fixture(count=2,{wait,lose=false,storageOutage=false}={}){
  const jobs=Array.from({length:count},(_,n)=>({id:id(n+1),record_id:n+1,title:`合成 ${n}`,state:'pending',retry_after:0})),calls=[],repairs=[]
  let active=0,maxActive=0,owner=1,lost=false,outaged=false
  const summary=page=>{const counts={};jobs.forEach(j=>counts[j.state]=(counts[j.state]||0)+1);const pending=jobs.filter(j=>['pending','processing','failed'].includes(j.state));return {contract:'journal.posters.v1',counts,page,page_size:20,remaining:pending.length,jobs:pending.slice((page-1)*20,page*20)}}
  const engine=createPosterController({getSession:()=>owner,makeId:()=>id(99),client:{get:async(path,{params={}}={})=>{
    if(path.endsWith('preview/'))return {data:{contract:'journal.posters.v1',eligible:count,token:'frozen-token'}}
    return {data:summary(params.page||1)}
  },post:async(path,body)=>{
    calls.push({path,body:structuredClone(body)})
    if(path==='journal-posters/'){repairs.push(structuredClone(body));return {data:{...summary(1),job_ids:jobs.map(j=>j.id)}}}
    const job=jobs.find(j=>path.includes(j.id));assert.ok(job)
    if(job.state==='saved')return {data:{...job}}
    if(storageOutage&&!outaged){outaged=true;job.state='failed';return {data:{...job,error_code:'storage'}}}
    active++;maxActive=Math.max(maxActive,active)
    if(wait)await wait.promise
    job.state='saved';active--
    if(lose&&!lost){lost=true;throw new Error('response lost after commit')}
    return {data:{...job}}
  }}})
  return {engine,jobs,calls,repairs,summary,maxActive:()=>maxActive,switchOwner:()=>owner++}
}

test('status reads and opening a workspace do not resume pending image writes',async()=>{
  const f=fixture();f.engine.setActive(true);await f.engine.refresh();f.engine.setActive(false);f.engine.setActive(true)
  await idle(f.engine);assert.equal(f.calls.length,0);assert.equal(f.engine.getSnapshot().data.remaining,2)
})

test('confirmed import image queue processes one at a time, deduplicates receipts and reads all resume pages',async()=>{
  const f=fixture(42);f.engine.setActive(true);await f.engine.resume();await idle(f.engine)
  assert.equal(f.calls.length,42);assert.equal(f.maxActive(),1);assert.equal(f.engine.getSnapshot().data.counts.saved,42)
  f.engine.enqueue([id(1)]);await idle(f.engine);const count=f.calls.length
  f.engine.enqueue([id(1)]);await idle(f.engine);assert.equal(f.calls.length,count)
})

test('closing pauses after the active image, reopening requires an explicit continue',async()=>{
  const wait=deferred(),f=fixture(3,{wait});f.engine.setActive(true);f.engine.enqueue(f.jobs.map(j=>j.id))
  f.engine.setActive(false);wait.resolve();await idle(f.engine)
  assert.equal(f.jobs.filter(j=>j.state==='saved').length,1)
  f.engine.setActive(true);f.engine.enqueue(f.jobs.map(j=>j.id));await idle(f.engine)
  assert.equal(f.calls.length,1)
  await f.engine.resume();await idle(f.engine);assert.equal(f.jobs.filter(j=>j.state==='saved').length,3)
})

test('lost media receipt stops the queue; refreshing finds the committed image without repeating it',async()=>{
  const f=fixture(3,{lose:true});f.engine.setActive(true);f.engine.enqueue(f.jobs.map(j=>j.id));await idle(f.engine)
  assert.equal(f.calls.length,1);assert.match(f.engine.getSnapshot().error,/作品已经保存/)
  await f.engine.refresh();assert.equal(f.engine.getSnapshot().data.remaining,2)
  await f.engine.resume();await idle(f.engine);assert.equal(f.calls.length,3)
  assert.equal(f.calls.filter(c=>c.path.includes(id(1))).length,1)
})

test('storage outage stops automatic image writes while later confirmed import jobs stay recoverable',async()=>{
  const f=fixture(3,{storageOutage:true});f.engine.setActive(true);f.engine.enqueue([id(1),id(2)]);await idle(f.engine)
  assert.equal(f.calls.length,1);assert.match(f.engine.getSnapshot().error,/媒体存储暂时不可用/)
  f.engine.enqueue([id(3)]);await idle(f.engine);assert.equal(f.calls.length,1)
  await f.engine.resume();await idle(f.engine);assert.equal(f.calls.length,4);assert.equal(f.engine.getSnapshot().data.counts.saved,3)
})

test('repair checks do not upload, confirmation uses frozen scope and explicit request identity',async()=>{
  const f=fixture();f.engine.setActive(true);await f.engine.check()
  assert.equal(f.calls.length,0);assert.equal(f.engine.getSnapshot().preview.eligible,2)
  await f.engine.repair();await idle(f.engine)
  assert.deepEqual(f.repairs,[{token:'frozen-token',request_id:id(99)}]);assert.equal(f.calls.length,3)
})

test('account switch during image IO cannot populate the next owner state',async()=>{
  const wait=deferred(),f=fixture(2,{wait});f.engine.setActive(true);f.engine.enqueue(f.jobs.map(j=>j.id));f.switchOwner();wait.resolve()
  for(let n=0;n<4;n++)await new Promise(setImmediate)
  assert.equal(f.calls.length,1);assert.equal(f.engine.getSnapshot().data,null)
})

test('media progress rejects inconsistent counts and duplicated rows',()=>{
  const f=fixture();assert.equal(validPosterSummary(f.summary(1)),true)
  assert.equal(validPosterSummary({...f.summary(1),remaining:99}),false)
  assert.equal(validPosterSummary({...f.summary(1),jobs:[f.jobs[0],f.jobs[0]]}),false)
})
