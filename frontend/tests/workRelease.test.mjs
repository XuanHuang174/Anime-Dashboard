import test from 'node:test'
import assert from 'node:assert/strict'
import { workRelease } from '../src/utils/workRelease.js'

test('detail preserves the reported date precision and calendar quarter', () => {
  for (const [release, label, quarter] of [
    ['2024-02-29', '2024年2月29日', '冬季'], ['2026-04', '2026年4月', '春季'],
    ['2026-09-30', '2026年9月30日', '夏季'], ['2026-10-01', '2026年10月1日', '秋季'],
    ['2026', '2026年'], ['2025-02-29', '2025年2月', '冬季']
  ]) {
    const result = workRelease({ release, season: '2020-4' })
    assert.equal(result.label, label)
    assert.equal(result.quarter, quarter)
  }
})
test('catalog fallback never fabricates an exact day', () => {
  assert.deepEqual(workRelease({ season: '2026-7' }), { label: '2026年7月', quarter: '夏季' })
  assert.equal(workRelease({ season: '2026-07-01' }).label, '2026年7月')
  assert.equal(workRelease({ year: 2027 }).label, '2027年')
  assert.equal(workRelease({}).label, '放送时间待补充')
})
