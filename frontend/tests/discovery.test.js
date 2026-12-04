import test from 'node:test'
import assert from 'node:assert/strict'
import { discoveryReturn, discoveryPosition, rememberDiscovery, validateDiscovery } from '../src/utils/discovery.js'

test('discovery return preserves only its internal directory location', () => {
  assert.equal(discoveryReturn({ pathname: '/discover', search: '?tag=音乐&cursor=abc' }), '/discover?tag=音乐&cursor=abc')
  for (const value of [null, {}, { pathname: '//evil.test', search: '' }, { pathname: '/dashboard', search: '' }, { pathname: '/discover', search: '//evil.test' }, { pathname: '/discover', search: '?q=\n' }]) assert.equal(discoveryReturn(value), '/discover')
})
test('reading coordinates are bounded and do not cache catalog responses', () => {
  for (let i = 0; i < 20; i++) rememberDiscovery(String(i), { y: i*100, item: i })
  assert.equal(discoveryPosition('0'), undefined)
  assert.deepEqual(discoveryPosition('19'), { y: 1900, item: 19 })
})
test('unready backend responses fail locally instead of breaking public rendering', () => {
  const empty = { version: 'public-discovery.v1', results: [], next: null, previous: null, filters: { tags: [], types: [] } }
  assert.equal(validateDiscovery(empty), empty)
  for (const data of [{}, null, { ...empty, version: 'old' }, { ...empty, results: [{}] }, { ...empty, filters: null }]) assert.throws(() => validateDiscovery(data))
})
test('public details must match the exact canonical identity and bounded text', () => {
  const item = { bangumi_id: 1, title: '公开作品', original: '', season: '', type: 'TV', cover: '', href: '/discover/1', tags: [], score: null, synopsis: '', source_url: 'https://bgm.tv/subject/1' }
  const data = { version: 'public-discovery.v1', item }
  assert.equal(validateDiscovery(data, 1), data)
  assert.throws(() => validateDiscovery(data, 2))
  assert.throws(() => validateDiscovery({ ...data, item: { ...item, synopsis: 'x'.repeat(20001) } }, 1))
  assert.throws(() => validateDiscovery({ ...data, item: { ...item, source_url: 'https://outside.test' } }, 1))
})
