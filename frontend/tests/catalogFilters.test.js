import test from 'node:test'
import assert from 'node:assert/strict'
import { activeFilters, catalogFilters, filterChanges } from '../src/utils/catalogFilters.js'

test('directory defaults depend on scope and keyword without pinning them in links', () => {
  for (const [scope, query, region, votes] of [
    ['curated', '', '日本', '100'], ['curated', '星', '日本', '0'], ['all', '', 'any', '0'],
  ]) {
    const { values, defaults } = catalogFilters(new URLSearchParams(), scope, query)
    assert.equal(values.region, region)
    assert.equal(values.min_votes, votes)
    assert.deepEqual(activeFilters(values, defaults), [])
    assert.ok(Object.values(filterChanges(values, defaults)).every(v => v === ''))
  }
})

test('upcoming uses no implicit vote threshold and a compatible sort', () => {
  const { values, defaults } = catalogFilters(new URLSearchParams('release=upcoming'), 'curated', '')
  assert.equal(values.min_votes, '0')
  assert.deepEqual(activeFilters(values, defaults), [{ key: 'release', label: '待播' }])
  for (const sort of ['merit', 'score', null]) assert.equal(filterChanges(values, defaults, sort).sort, 'newest')
  for (const sort of ['popular', 'oldest', 'newest']) assert.ok(!('sort' in filterChanges(values, defaults, sort)))
})

test('clear a single criterion and retain explicit unlimited values', () => {
  const params = new URLSearchParams('year=2026&quarter=4&tag=日常&min_votes=0&region=any&type=TV')
  const { values, defaults } = catalogFilters(params, 'curated', '')
  const changes = filterChanges({ ...values, year: '' }, defaults, 'newest')
  assert.equal(changes.year, '')
  assert.equal(changes.min_votes, '0')
  assert.equal(changes.region, 'any')
  assert.deepEqual(activeFilters(values, defaults).map(f => f.label), ['日常', '2026 年', '秋季', 'TV', '不限地区', '不限评分人数'])
})
