import test from 'node:test'
import assert from 'node:assert/strict'
import {createExplicitOperation} from '../src/utils/explicitOperation.js'
import {entryCommand,validateEntry} from '../src/utils/discoveryEntry.js'
import {feedbackBody,feedbackModule,validateFeedbackReceipt,validateFeedbackList} from '../src/utils/siteFeedback.js'
const entry=()=>({version:'discovery-entry.e3.v1',owner_id:7,bangumi_id:10,replayed:false,record:null})
const validate=(d,o)=>validateEntry(d,o,10),session=()=> 'subject:7'
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}}
test('entry command only includes explicit current-state fields, with no inferred date or private text',()=>{
  const body=entryCommand(entry(),{status:'completed',watched:'',total:'',score:''})
  assert.deepEqual(body,{expected_record_id:null,expected_revision:0,expected_updated_at:'',watch_status:'completed',personal_score:null})
  for(const patch of [{status:'bad'},{watched:'13',total:'12'},{score:'NaN'},{score:'9.11'},{watched:'-1'},{watched:'10001'}])assert.throws(()=>entryCommand(entry(),{status:'watching',watched:'',total:'',score:'',...patch}))
})
test('entry validators reject another account and mismatched identity',()=>{
  assert.equal(validateEntry(entry(),session(),10).record,null)
  for(const [data,owner,id]of [[entry(),'subject:8',10],[entry(),session(),11],[{...entry(),record:{id:1}},session(),10]])assert.throws(()=>validateEntry(data,owner,id))
})
test('uncertain write keeps UUID/body, blocks new write and reads, then safely replays',async()=>{
  const bodies=[];let gets=0
  const c=createExplicitOperation({client:{get:async()=>{gets++;return{data:entry()}},post:async(_,b)=>{bodies.push(b);if(bodies.length===1)throw Error('lost');return{data:{...entry(),replayed:true}}}},url:'entry',getSession:session,validate,uuid:()=> 'original'})
  await c.read();await c.submit({watch_status:'completed'});assert.ok(c.getSnapshot().pending);await c.read();await c.submit({watch_status:'plan'});assert.equal(gets,1);assert.equal(bodies.length,1)
  assert.ok(await c.submit(null,true));assert.deepEqual(bodies[0],bodies[1]);assert.equal(c.getSnapshot().pending,null);c.dispose()
})
test('version conflict demands a reread and never discards the current record',async()=>{
  const c=createExplicitOperation({client:{get:async()=>({data:entry()}),post:async()=>{throw{response:{status:409}}}},url:'entry',getSession:session,validate})
  await c.read();await c.submit({});assert.equal(c.getSnapshot().conflict,true);assert.equal(await c.submit({}),false);await c.read();assert.equal(c.getSnapshot().conflict,false);c.dispose()
})
test('a failed conflict reread cannot enable an overwrite with old data',async()=>{
  let reads=0,posts=0;const c=createExplicitOperation({client:{get:async()=>{if(++reads===2)throw Error('offline');return{data:entry()}},post:async()=>{posts++;throw{response:{status:409}}}},url:'entry',getSession:session,validate})
  await c.read();await c.submit({});await c.read();assert.equal(c.getSnapshot().conflict,true);await c.submit({});assert.equal(posts,1);await c.read();assert.equal(c.getSnapshot().conflict,false);c.dispose()
})
test('rate limiting during an uncertain retry cannot lose the original operation UUID',async()=>{
  const bodies=[];const c=createExplicitOperation({client:{post:async(_,body)=>{bodies.push(body);if(bodies.length===1)throw Error('lost');if(bodies.length===2)throw{response:{status:429}};return{data:entry()}}},url:'entry',getSession:session,validate,initial:{},uuid:()=> 'same-operation'})
  await c.submit({watch_status:'completed'});await c.submit(null,true);assert.equal(c.getSnapshot().pending.operation_id,'same-operation');assert.equal(await c.submit({watch_status:'plan'}),false);await c.submit(null,true);assert.equal(bodies.length,3);assert.deepEqual(bodies[0],bodies[2]);c.dispose()
})
test('late owner response and disposed save cannot enter a new form',async()=>{
  let owner='subject:7';const a=defer(),c=createExplicitOperation({client:{get:()=>a.promise},url:'entry',getSession:()=>owner,validate})
  const read=c.read();owner='subject:8';a.resolve({data:entry()});assert.equal(await read,false);assert.equal(c.getSnapshot().data,null);c.dispose()
  const b=defer(),next=createExplicitOperation({client:{post:()=>b.promise},url:'entry',getSession:session,validate,initial:{}});const save=next.submit({});next.dispose();b.resolve({data:entry()});assert.equal(await save,false);assert.equal(next.getSnapshot().data,null)
})
test('feedback only sends user-confirmed content, no diagnostic data by default',()=>{
  const form={category:'data',module:'catalog',bangumi_id:10,description:'这是一条问题说明。',contact:'',diagnostics:false}
  const body=feedbackBody(form,[1440,900]);assert.deepEqual(body.diagnostics,{});assert.equal(body.bangumi_id,10)
  assert.deepEqual(feedbackBody({...form,diagnostics:true},[390,740]).diagnostics,{module:'catalog',version:'public-workspace.e3.v1',viewport:[390,740]})
  for(const patch of [{description:'短'},{description:'长'.repeat(2001)},{contact:'bad'},{bangumi_id:-1},{module:'https://private/?token=x'}])assert.throws(()=>feedbackBody({...form,...patch},[1440,900]))
})
test('feedback route mapping retains a module name, never private URL parameters',()=>{
  assert.equal(feedbackModule('/discover/123?token=private'),'catalog');assert.equal(feedbackModule('/dashboard?record=7'),'journal');assert.equal(feedbackModule('/'),'home')
})
test('receipt and history are validated against the current owner, with bounded entries',()=>{
  const receipt='01234567-0123-4123-8123-012345678901',d={version:'site-feedback.e3.v1',receipt,status:'open',owner_id:7}
  assert.equal(validateFeedbackReceipt(d,session(),false),d);assert.throws(()=>validateFeedbackReceipt(d,'subject:8',false));assert.throws(()=>validateFeedbackReceipt(d,'anonymous',true))
  const list={version:'site-feedback.e3.v1',owner_id:7,staff:false,count:0,page:1,pages:1,results:[]}
  assert.equal(validateFeedbackList(list,session()),list);assert.throws(()=>validateFeedbackList(list,'subject:8'));assert.throws(()=>validateFeedbackList({...list,results:Array(11).fill({})},session()))
})
