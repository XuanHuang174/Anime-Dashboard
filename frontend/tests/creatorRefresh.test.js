import test from 'node:test'
import assert from 'node:assert/strict'
import {createCreatorRefresh} from '../src/utils/creatorRefresh.js'
import {createCreatorController} from '../src/utils/creators.js'
import {creatorWorkspace} from './fixtures/creatorContract.js'

test('focus within five minutes does nothing; unchanged probes preserve objects and edit drafts',async()=>{
  let now=1000,calls=0,loads=0,clears=0,note=''
  const original={refresh_revision:'a'},state={data:original},context=creatorWorkspace().content_scope_context
  let revision='a'
  const policy=createCreatorRefresh({client:{creatorRefresh:async()=>{calls++;return {contract_version:'creators.refresh.v1',refresh_revision:revision,refresh_valid_until:null,content_scope_context:context}}},
    params:{mode:'follows'},scope:'safe',getState:()=>state,load:async()=>loads++,clear:()=>clears++,notice:v=>note=v,current:()=>true,clock:()=>now})
  policy.loaded();now+=299999;await policy.check();assert.equal(calls,0)
  now++;await policy.check();assert.equal(calls,1);assert.equal(loads,0);assert.equal(state.data,original)
  policy.setEditing(true);revision='b';await policy.check(true);assert.equal(loads,0);assert.match(note,/草稿/)
  policy.setEditing(false);await new Promise(r=>setTimeout(r,0));assert.equal(loads,1);assert.equal(clears,0)
})
test('ordinary network errors preserve permitted data, auth loss clears it and late requests cannot publish',async()=>{
  let clears=0,notice='',current=true,error=new Error('offline')
  const state={data:{refresh_revision:'a'}}
  const policy=createCreatorRefresh({client:{creatorRefresh:async()=>{throw error}},params:{mode:'follows'},scope:'safe',getState:()=>state,load:async()=>{},clear:()=>clears++,notice:v=>notice=v,current:()=>current})
  await policy.check(true);assert.equal(clears,0);assert.match(notice,/保留/)
  error={response:{status:403}};await policy.check(true);assert.equal(clears,1)
  current=false;await policy.check(true);assert.equal(clears,1)
})
test('failed manual reread retains confirmed data only for transient failures',async()=>{
  let error=null
  const controller=createCreatorController({kind:'studio',id:201,client:{creatorWorkspace:async()=>{if(error)throw error;return creatorWorkspace()}}})
  await controller.load();const original=controller.getSnapshot().data
  error=new Error('offline');await controller.load();assert.equal(controller.getSnapshot().data,original)
  error={response:{status:404}};await controller.load();assert.equal(controller.getSnapshot().data,null)
})
