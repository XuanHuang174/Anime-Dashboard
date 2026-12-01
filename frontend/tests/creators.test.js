import test from 'node:test'
import assert from 'node:assert/strict'
import {createCreatorController,validateCreatorWorkspace,validateCreatorFollows,safeCreatorUrl} from '../src/utils/creators.js'
import {createRecommendationClient} from '../src/api/recommendationClient.js'
import {creditsRoute,creditsNavigationState} from '../src/utils/recommendationCredits.js'
import {creatorFollow,creatorWorkspace,creatorFollows} from './fixtures/creatorContract.js'
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:v=>resolve(v)}}
const ack=(revision=1)=>({contract_version:'creators.follows.v1',revision,follow:creatorFollow()})
test('creator projections reject inconsistent own statistics, unsafe URLs and wrong identities',()=>{
  assert.equal(validateCreatorWorkspace(creatorWorkspace(),{kind:'studio',id:201}).statistics.average_score,8.8)
  for(const change of [v=>v.entity.person_id=9,v=>v.follow_revision=-1,v=>v.statistics.completed=30,v=>v.statistics.average_score=11,v=>v.statistics.rated_completed=0,v=>v.profile.image_url='javascript:alert(1)',v=>v.follow={...creatorFollow(),person_id:9},v=>delete v.content_scope_context]){
    const bad=creatorWorkspace();change(bad);assert.throws(()=>validateCreatorWorkspace(bad,{kind:'studio',id:201}))
  }
  assert.equal(safeCreatorUrl('//example.org/pic'),null);assert.equal(safeCreatorUrl('data:image/svg+xml,xx'),null)
  assert.equal(safeCreatorUrl('/media/creator.png'),'/media/creator.png')
})
test('private follow pages retain unavailable identities and reject mismatched pagination or duplicates',()=>{
  const rows=[{...creatorFollow(),public_profile:null}]
  assert.equal(validateCreatorFollows(creatorFollows(rows)).results[0].public_profile,null)
  for(const change of [d=>d.count=99,d=>d.total=-1,d=>d.results[0].kind='director',d=>d.results[0].public_profile={name:'bad',image_url:'javascript:x'}]){
    const bad=creatorFollows(rows.map(r=>({...r})));change(bad);assert.throws(()=>validateCreatorFollows(bad))
  }
  assert.throws(()=>validateCreatorFollows(creatorFollows([rows[0],rows[0]])))
  assert.throws(()=>validateCreatorFollows(creatorFollows(),{page:1,revision:3}))
})
test('creator client scopes public projections while private edits never carry adult browsing parameters',async()=>{
  const calls=[]
  const transport={get:async(path,config)=>{calls.push({path,config});return {data:{}}},post:async(path,body,config)=>{calls.push({path,body,config});return {data:{}}},patch:async(path,body,config)=>{calls.push({path,body,config});return {data:{}}},delete:async(path,config)=>{calls.push({path,config});return {data:{}}}}
  const client=createRecommendationClient(transport,'include_adult')
  await assert.rejects(client.creatorWorkspace('studio',201))
  await assert.rejects(client.creatorFollows({page:2}))
  await client.creatorFollow('studio',201);await client.updateCreatorFollow('studio',201,{revision:0,note:'private'})
  await client.deleteCreatorFollow('studio',201,{revision:1})
  assert.equal(calls[0].config.params.content_scope,'include_adult');assert.equal(calls[1].config.params.content_scope,'include_adult')
  assert.equal(calls[2].config.params,undefined);assert.equal(calls[3].config.params,undefined)
  assert.deepEqual(calls[4].config.data,{revision:1})
})
test('older reads cannot replace a later page or a changed account',async()=>{
  const first=deferred(),second=deferred();let order=0,current=true
  const controller=createCreatorController({client:{creatorWorkspace:()=>++order===1?first.promise:second.promise},kind:'studio',id:201,isCurrent:()=>current})
  const a=controller.load(),b=controller.load();second.resolve(creatorWorkspace());await b
  first.resolve({...creatorWorkspace(),profile:{...creatorWorkspace().profile,name:'过期姓名'}});await a
  assert.notEqual(controller.getSnapshot().data.profile.name,'过期姓名')
  const next=deferred();const other=createCreatorController({client:{creatorWorkspace:()=>next.promise},kind:'studio',id:201,isCurrent:()=>current})
  const request=other.load();current=false;next.resolve(creatorWorkspace());await request
  assert.equal(other.getSnapshot().data,null)
})
test('duplicate follow clicks send one write and retain the saved acknowledgement even if reload fails',async()=>{
  const write=deferred();let calls=0,changes=0
  const controller=createCreatorController({kind:'studio',id:201,client:{creatorWorkspace:async()=>{throw new Error('offline')},createCreatorFollow:()=>{calls++;return write.promise}},onChanged:()=>changes++})
  const one=controller.mutate(creatorFollow(),'create',{revision:0}),two=controller.mutate(creatorFollow(),'create',{revision:0})
  write.resolve(ack());assert.equal((await one).revision,1);assert.equal(await two,null);assert.equal(calls,1);assert.equal(changes,1)
  assert.match(controller.getSnapshot().notice,/已保存/)
})
test('conflicts and uncertain writes never retry or silently overwrite a private draft',async()=>{
  for(const error of [{response:{status:409}},new Error('network lost')]){
    let count=0;const controller=createCreatorController({client:{updateCreatorFollow:async()=>{count++;throw error}}})
    assert.equal(await controller.mutate(creatorFollow(),'update',{revision:0,note:'未保存草稿'}),null)
    assert.equal(count,1);assert.equal(controller.getSnapshot().writing,false);assert.ok(controller.getSnapshot().error)
  }
})
test('logout or disposal while a follow save is pending cannot publish its acknowledgement',async()=>{
  const write=deferred();let changed=0
  const controller=createCreatorController({client:{updateCreatorFollow:()=>write.promise},onChanged:()=>changed++})
  const saving=controller.mutate(creatorFollow(),'update',{revision:0});controller.dispose();write.resolve(ack());assert.equal(await saving,null);assert.equal(changed,0)
})
test('follow management route retains journal origin and returns from an entity to follow workspace',()=>{
  assert.equal(creditsRoute('/recommendations/credits/follows').follows,true)
  const journal={pathname:'/dashboard',state:null},follow={pathname:'/recommendations/credits/follows',state:creditsNavigationState(journal,'safe')}
  const state=creditsNavigationState(follow,'safe')
  assert.equal(state.creditsFrom,follow.pathname);assert.equal(state.creditsBackground.pathname,'/dashboard')
})
test('deleted last pages return to an available page with the same follow revision',async()=>{
  const rows=Array.from({length:20},(_,i)=>({...creatorFollow(i+1),public_profile:null})),calls=[]
  const controller=createCreatorController({mode:'follows',initialQuery:{page:2},client:{creatorFollows:async query=>{calls.push(query);return creatorFollows(rows,query,'safe',3)}}})
  await controller.load()
  assert.equal(controller.getSnapshot().data.page,1)
  assert.equal(calls.length,2);assert.equal(calls[1].revision,3)
})
test('follow conflicts preserve adult context while real scope failures invalidate it',async()=>{
  let lost=0,code='creator_follows_changed'
  const client=createRecommendationClient({post:async()=>{throw {response:{status:409,data:{code}}}}},'include_adult',()=>lost++)
  await assert.rejects(client.createCreatorFollow('studio',201,{revision:0}));assert.equal(lost,0)
  code='recommendation_snapshot_changed'
  await assert.rejects(client.createCreatorFollow('studio',201,{revision:0}));assert.equal(lost,1)
})
