import test from 'node:test'
import assert from 'node:assert/strict'
import { relatedWorks } from '../src/utils/relatedWorks.js'

const work = (bangumi_id, ...tags) => ({ bangumi_id, tags })
const source = work(1, '校园', '日常')
test('related cards exclude self, history, duplicates and unrelated topics', () => {
  const rows = [source, work(2,'日常'), work(3,'校园'), work(3,'校园'), work(4,'战斗')]
  assert.deepEqual(relatedWorks(source, rows, [2]), [{work:rows[2], common:['校园']}])
  assert.deepEqual(relatedWorks(source, [], []), [])
})
test('overlap ranks first and ties keep the public catalog order', () => {
  const rows = [work(6,'日常'),work(3,'校园'),work(4,'校园'),work(5,'日常','校园')]
  const matches = relatedWorks(source, rows, [])
  assert.deepEqual(matches.map(m=>m.work.bangumi_id), [5,6,3])
  assert.deepEqual(matches[0].common, ['校园','日常'])
})
