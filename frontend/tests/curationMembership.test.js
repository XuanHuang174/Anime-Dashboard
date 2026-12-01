import test from 'node:test'
import assert from 'node:assert/strict'
import {curationReceiptMessage,validMembership} from '../src/utils/curations.js'
test('membership rejects wrong versions, lists, candidates and duplicate results',()=>{
  const data={contract_version:'journal.curations.membership.v1',version:4,results:[{list_id:'a',record_ids:[1]}]}
  assert.ok(validMembership(data,[1,2],4,['a']))
  for(const change of [v=>v.version++,v=>v.results[0].list_id='b',v=>v.results[0].record_ids=[3],v=>v.results[0].record_ids=[1,1]]){
    const other=structuredClone(data);change(other);assert.ok(!validMembership(other,[1,2],4,['a']))
  }
})
test('new mixed duplicate and replay outcomes have distinct feedback',()=>{
  assert.match(curationReceiptMessage({outcome:{added_count:2,existing_count:0}}),/新增收录 2/)
  assert.match(curationReceiptMessage({outcome:{added_count:1,existing_count:1}}),/另有 1 部已收录/)
  assert.match(curationReceiptMessage({outcome:{added_count:0,existing_count:2}}),/没有重复收录/)
  assert.match(curationReceiptMessage({replayed:true,outcome:{added_count:1,existing_count:0}}),/^已核对原操作结果/)
})
