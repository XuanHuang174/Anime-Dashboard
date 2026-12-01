import test from 'node:test'
import assert from 'node:assert/strict'
import {createActivityController,validateCreatorActivity} from '../src/utils/creatorActivity.js'
import {createRecommendationClient} from '../src/api/recommendationClient.js'
import {activityRow,creatorActivity,activityPreferences} from './fixtures/creatorActivityContract.js'
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:v=>resolve(v)}}
test('activity contracts reject duplicate, read-filter, scope and expiry inconsistencies',()=>{
  assert.equal(validateCreatorActivity(creatorActivity([activityRow(1)])).unread_count,1)
  for(const change of [d=>d.unread_count=99,d=>d.results.push(d.results[0]),d=>d.expires_at=d.server_time,d=>d.results[0].kind='director',d=>d.preferences.notifications_enabled='false',d=>d.content_scope_context.content_scope='include_adult']){
    const data=structuredClone(creatorActivity([activityRow(1)]));change(data);assert.throws(()=>validateCreatorActivity(data))
  }
  const bad=creatorActivity([{...activityRow(1),is_read:true}],{status:'unread'})
  assert.throws(()=>validateCreatorActivity(bad,{status:'unread'}))
})
test('reading activity never writes or marks items read',async()=>{
  let writes=0
  const controller=createActivityController({client:{creatorActivity:async()=>creatorActivity([activityRow(1)]),markCreatorActivity:async()=>writes++}})
  await controller.load();await controller.load()
  assert.equal(writes,0);assert.equal(controller.getSnapshot().data.unread_count,1)
})
test('read all sends the signed current selection once and reloads without old snapshot',async()=>{
  const write=deferred(),calls=[],queries=[]
  const controller=createActivityController({client:{creatorActivity:async query=>{queries.push(query);return creatorActivity([activityRow(1)],query)},markCreatorActivity:body=>{calls.push(body);return write.promise}}})
  await controller.load();const one=controller.mark('read_all'),two=controller.mark('read_all')
  write.resolve({contract_version:'creators.activity.mark.v1',processed:1,revision:1})
  assert.ok(await one);assert.equal(await two,null);assert.equal(calls.length,1)
  assert.equal(calls[0].snapshot,'synthetic-activity:0');assert.equal(queries.at(-1).snapshot,undefined)
})
test('activity conflicts clear old data and never retry uncertain writes',async()=>{
  let writes=0
  const controller=createActivityController({client:{creatorActivity:async()=>creatorActivity([activityRow(1)]),markCreatorActivity:async()=>{writes++;throw {response:{status:409}}}}})
  await controller.load();assert.equal(await controller.mark('read',1),null)
  assert.equal(writes,1);assert.equal(controller.getSnapshot().data,null);assert.ok(controller.getSnapshot().error)
})
test('private notification preferences stay available if public activity fails',async()=>{
  let body
  const controller=createActivityController({client:{creatorActivity:async()=>{throw {response:{status:503}}},creatorActivityPreferences:async()=>activityPreferences(7,true),saveCreatorActivityPreferences:async input=>{body=input;return activityPreferences(8,false)}}})
  await controller.load();assert.equal(controller.getSnapshot().preferences.notifications_enabled,true)
  await controller.preference(false);assert.deepEqual(body,{revision:7,notifications_enabled:false})
  assert.equal(controller.getSnapshot().preferences.revision,8)
  assert.equal(controller.getSnapshot().preferences.notifications_enabled,false)
})
test('late activity and preference responses cannot cross account/session boundaries',async()=>{
  const response=deferred();let current=true
  const controller=createActivityController({client:{creatorActivity:()=>response.promise},isCurrent:()=>current})
  const request=controller.load();current=false;response.resolve(creatorActivity([activityRow(1)]));await request
  assert.equal(controller.getSnapshot().data,null);assert.equal(controller.getSnapshot().preferences,null)
})
test('public activity scope is independent from private notification preferences',async()=>{
  const calls=[]
  const transport={get:async(path,config)=>{calls.push({path,config});return {data:path.endsWith('preferences/')?activityPreferences():{}}},patch:async(path,body,config)=>{calls.push({path,body,config});return {data:activityPreferences(1,true)}}}
  const client=createRecommendationClient(transport,'include_adult')
  await assert.rejects(client.creatorActivity({page:1}))
  await client.creatorActivityPreferences();await client.saveCreatorActivityPreferences({revision:0,notifications_enabled:true})
  assert.equal(calls[0].config.params.content_scope,'include_adult');assert.equal(calls[1].config.params,undefined);assert.equal(calls[2].config.params,undefined)
})
