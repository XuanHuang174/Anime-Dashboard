import test from 'node:test'
import assert from 'node:assert/strict'
import {CONTRACT,createImportController,decisionFor,validPage,validPlan,validJsonPage} from '../src/utils/importWorkspace.js'
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const item=n=>({id:id(n+100),position:n-1,record_id:n,kind:'changed',applied:false,source:{values:{chinese_title:`合成 ${n}`,review:''}},comparison:{first_review:true,fields:[{field:'chinese_title',before:`合成 ${n}`,after:`合成 ${n}`,changed:false,source_empty:false},{field:'review',before:'本地长评',after:'',changed:true,source_empty:true}]}})
function plan(total=1,revision=1){return {contract_version:CONTRACT,source:'bangumi',id:id(1),uid:'synthetic',status:'ready',cursor:total,total,revision,counts:{changed:total},applied:0,expires_at:'2099-01-01T00:00:00Z',token:'server-token'}}
function page(p=1,total=1,revision=1){return {...plan(total,revision),page:p,page_size:20,count:total,items:Array.from({length:Math.min(20,Math.max(0,total-(p-1)*20))},(_,i)=>item((p-1)*20+i+1))}}
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:v=>resolve(v)}}
function harness({total=1,post,get}={}){
  let serial=1,session=1;const calls=[]
  const client={post:async(path,body)=>{calls.push({path,body:structuredClone(body)});return post?post(path,body):{data:plan(total)}},get:async(path,config)=>get?get(path,config):{data:page(config.params.page,total)}}
  const engine=createImportController({client,getSession:()=>session,makeId:()=>id(++serial),pause:async()=>{}})
  return {engine,calls,changeSession:()=>{session++}}
}
test('source and JSON pages reject incomplete or inconsistent summaries',()=>{
  assert.equal(validPage(page(),{id:id(1)}),true)
  for(const mutate of [p=>p.items=[],p=>p.count=2,p=>p.cursor=0,p=>p.items[0].source={},p=>p.items[0].kind='removed',p=>p.counts.changed=2]){const bad=page();mutate(bad);assert.equal(validPage(bad,{id:id(1)}),false)}
  const restore=Object.fromEntries(['with_history','events_in_file','rounds_in_file','preserved_history','new_baselines','replaced_history','removed_history_events','plans_in_file','preserved_plans','cleared_plans','replaced_plans','removed_plans'].map(k=>[k,0]))
  const curations=Object.fromEntries(['lists_in_file','added_lists','replaced_lists','removed_lists','preserved_lists','entries','linked_entries','unavailable_entries'].map(k=>[k,0]))
  const json={contract_version:CONTRACT,source:'json',snapshot:'a'.repeat(64),file_digest:'b'.repeat(64),restore:{...restore,curations:{mode:'preserve',...curations},token:'proof',incoming_count:0,removed_count:1},page:1,page_size:20,count:1,counts:{removed:1},items:[{kind:'removed',title:'将移除',fields:[]}]}
  assert.equal(validJsonPage(json),true);assert.equal(validJsonPage({...json,snapshot:undefined}),false)
  const partial=structuredClone(json);delete partial.restore.removed_history_events;assert.equal(validJsonPage(partial),false)
  assert.equal(validPlan({...plan(),status:'ready',cursor:0}),false)
})
test('existing fields default to keep and empty source requires explicit per-field clearing',()=>{
  const row=item(1)
  assert.equal(decisionFor(row,null),null)
  assert.deepEqual(decisionFor(row,{action:'keep'}),{item_id:row.id,action:'keep'})
  assert.equal(decisionFor(row,{action:'source',fields:['review']}),null)
  assert.deepEqual(decisionFor(row,{action:'source',fields:['review'],clear_fields:['review']}),{item_id:row.id,action:'source',fields:['review'],clear_fields:['review']})
  assert.equal(decisionFor(row,{action:'source',fields:['unknown']}),null)
  assert.deepEqual(decisionFor(row,{action:'fill-empty',fields:['review']}),{item_id:row.id,action:'fill-empty',fields:['review'],clear_fields:[]})
  assert.equal(decisionFor({...row,applied:true},{action:'keep'}),null)
  assert.equal(decisionFor({...row,kind:'needs_review'},{action:'create'}),null)
})
test('reading and choosing across pages never writes journal data',async()=>{
  const {engine,calls}=harness({total:21});await engine.start('synthetic')
  engine.choose(engine.getSnapshot().data.items[0],{action:'keep'});await engine.read(2)
  engine.choose(engine.getSnapshot().data.items[0],{action:'keep'})
  assert.equal(Object.keys(engine.getSnapshot().choices).length,2);await engine.read(1)
  assert.equal(Object.keys(engine.getSnapshot().choices).length,2);assert.equal(calls.filter(c=>c.path.endsWith('/apply/')).length,0)
  engine.clear();assert.equal(Object.keys(engine.getSnapshot().choices).length,0)
})
test('StrictMode cleanup/setup remains usable and session change rejects late reads',async()=>{
  const late=deferred(),{engine,changeSession}=harness({get:()=>late.promise})
  engine.dispose();engine.activate();const read=engine.start('synthetic');await Promise.resolve();changeSession();late.resolve({data:page()});await read
  assert.equal(engine.getSnapshot().data,null);const before=engine.getSnapshot();await engine.apply();assert.equal(engine.getSnapshot(),before)
})
test('lost create response reuses the original UID and request UUID',async()=>{
  let once=true;const {engine,calls}=harness({post:async()=>{if(once){once=false;throw new Error('lost response')}return {data:plan()}}})
  await engine.start('synthetic');assert.ok(engine.getSnapshot().createRequest)
  await engine.start('different');assert.deepEqual(calls[0].body,calls[1].body);assert.equal(engine.getSnapshot().plan.uid,'synthetic')
})
test('source scan resumes from saved cursor and does not apply any decisions',async()=>{
  let revision=0;const {engine,calls}=harness({post:async(path,body)=>({data:path.endsWith('/scan/')?{...plan(2,++revision),cursor:body.cursor+1,status:body.cursor===0?'reading':'ready',counts:{changed:body.cursor+1}}:{...plan(2,0),cursor:0,status:'reading',counts:{}}}),get:async()=>({data:page(1,2,2)})})
  await engine.start('synthetic');assert.equal(engine.getSnapshot().plan.cursor,2)
  assert.deepEqual(calls.filter(c=>c.path.endsWith('/scan/')).map(c=>c.body.cursor),[0,1]);assert.equal(calls.length,3)
})
test('uncertain apply preserves exact original UUID and body, blocks replacement, and replays once',async()=>{
  let attempts=0,changed=0
  const {engine,calls}=harness({post:async(path,body)=>{
    if(!path.endsWith('/apply/'))return {data:plan()}
    if(++attempts===1)throw new Error('receipt lost')
    return {data:{contract_version:CONTRACT,plan_id:id(1),revision:2,replayed:true,results:body.decisions.map(d=>({...d,record_id:1,fields:[]}))}}
  },get:async()=>({data:page(1,1,attempts===2?2:1)})})
  await engine.start('synthetic');engine.choose(item(1),{action:'keep'});await engine.apply()
  assert.ok(engine.getSnapshot().pending);assert.equal(engine.reset(),false)
  engine.choose(item(1),{action:'source',fields:['chinese_title']});await engine.read(1)
  await engine.apply();const writes=calls.filter(c=>c.path.endsWith('/apply/'))
  assert.deepEqual(writes[0].body,writes[1].body);assert.equal(engine.getSnapshot().pending,null);assert.equal(engine.getSnapshot().receipt.replayed,true)
})
test('known conflict keeps drafts and malformed success stays pending for original-operation retry',async()=>{
  let invalid=false;const {engine}=harness({post:async(path)=>{if(!path.endsWith('/apply/'))return {data:plan()};if(invalid)return {data:{}};throw {response:{status:409,data:{detail:'本地已变化'}}}}})
  await engine.start('synthetic');engine.choose(item(1),{action:'keep'});await engine.apply()
  assert.equal(engine.getSnapshot().pending,null);assert.equal(Object.keys(engine.getSnapshot().choices).length,1);assert.match(engine.getSnapshot().error,/本地已变化/)
  assert.equal(engine.getSnapshot().conflict,true);engine.clear();engine.reset();await engine.start('synthetic');engine.choose(item(1),{action:'keep'})
  invalid=true;await engine.apply();assert.ok(engine.getSnapshot().pending)
})
test('a newer plan version clears stale cross-page choices before another application',async()=>{
  let revision=1;const {engine}=harness({get:async()=>({data:page(1,1,revision)})})
  await engine.start('synthetic');engine.choose(item(1),{action:'keep'});revision=2;await engine.read()
  assert.deepEqual(engine.getSnapshot().choices,{});assert.match(engine.getSnapshot().notice,/版本已变化/)
})
