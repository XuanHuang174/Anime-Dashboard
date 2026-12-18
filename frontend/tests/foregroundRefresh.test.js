import test from 'node:test'
import assert from 'node:assert/strict'
import {refreshGate,freshness,temporaryFailure} from '../src/utils/foregroundRefresh.js'

test('short focus bursts are local; only visible stale queries revalidate once',async()=>{
  let now=0,count=0,hidden=false
  const gate=refreshGate({ttl:freshness.airing,now:()=>now,blocked:()=>hidden,run:()=>count++})
  now=599999
  await gate.wake()
  assert.equal(count,0)
  now++;hidden=true
  await gate.wake()
  assert.equal(count,0)
  hidden=false
  await Promise.all([gate.wake(),gate.wake(),gate.wake()])
  assert.equal(count,1)
  await gate.wake()
  assert.equal(count,1)
})
test('private changes coalesce during editing and after in-flight requests',async()=>{
  let blocked=true,reads=0,finish
  const gate=refreshGate({ttl:freshness.private,blocked:()=>blocked,run:async()=>{
    reads++
    if(reads===1)await new Promise(resolve=>{finish=resolve})
  }})
  await gate.wake(true);await gate.wake(true)
  assert.equal(reads,0)
  blocked=false
  const pending=gate.wake()
  await gate.wake(true);await gate.wake(true)
  assert.equal(reads,1)
  finish();await pending
  assert.equal(reads,2)
  gate.close();await gate.wake(true)
  assert.equal(reads,2)
})
test('never fall back to cached data on expired identity, access denial or snapshot conflict',()=>{
  for(const status of [400,401,403,404,409])assert.equal(temporaryFailure({response:{status}}),false)
  for(const status of [429,502,503])assert.equal(temporaryFailure({response:{status}}),true)
})
