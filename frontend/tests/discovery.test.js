import test from 'node:test'
import assert from 'node:assert/strict'
import { DISCOVERY_QUICK_TAGS, distinctOriginalTitle, discoveryReturn, discoveryPosition, rememberDiscovery, validateDiscovery, validateDiscoveryJournal } from '../src/utils/discovery.js'

test('common genre shortcuts follow catalog order and duplicate original names stay quiet', () => {
  assert.deepEqual(DISCOVERY_QUICK_TAGS, ['', '日常', '治愈', '喜剧', '校园', '恋爱', '百合', '科幻', '奇幻'])
  assert.equal(distinctOriginalTitle({ title:'CLANNAD ～AFTER STORY～', original:'CLANNAD ~AFTER STORY~' }), false)
  assert.equal(distinctOriginalTitle({ title:'星际牛仔', original:'カウボーイビバップ' }), true)
})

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
  assert.equal(validateDiscovery({ ...data, item: { ...item, can_explore: false } }, 1).item.can_explore, false)
  assert.throws(() => validateDiscovery({ ...data, item: { ...item, can_explore: 'false' } }, 1))
  assert.throws(() => validateDiscovery(data, 2))
  assert.throws(() => validateDiscovery({ ...data, item: { ...item, synopsis: 'x'.repeat(20001) } }, 1))
  assert.throws(() => validateDiscovery({ ...data, item: { ...item, source_url: 'https://outside.test' } }, 1))
})

test('private discovery overlays reject another account and unsolicited identities', () => {
  const payload = { version: 'discovery-journal.v1', owner_id: 42, results: [{ bangumi_id: 1, record_id: 7, watch_status: 'completed' }] }
  assert.equal(validateDiscoveryJournal(payload, [1], 'subject:42')[1].record_id, 7)
  assert.throws(() => validateDiscoveryJournal(payload, [1], 'subject:43'))
  assert.throws(() => validateDiscoveryJournal(payload, [2], 'subject:42'))
  assert.throws(() => validateDiscoveryJournal({ ...payload, results: [...payload.results, ...payload.results] }, [1, 2], 'subject:42'))
  assert.throws(() => validateDiscoveryJournal({ ...payload, results: [{ bangumi_id: 1, record_id: null, watch_status: 'completed' }] }, [1], 'subject:42'))
})

test('removed public works are absent rather than incorrectly marked as not owned', () => {
  assert.deepEqual(validateDiscoveryJournal({ version: 'discovery-journal.v1', owner_id: 42, results: [] }, [1], 'subject:42'), {})
})
