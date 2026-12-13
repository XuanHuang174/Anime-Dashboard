import test from 'node:test'
import assert from 'node:assert/strict'
import { workEpisode } from '../src/utils/workEpisode.js'

const now = Date.parse('2026-12-13T00:00:00Z')
const day = 86400000
const at = delta => new Date(now + delta).toISOString()
const data = {
  source: { status: 'fresh', precise_ready: true, observed_at: at(-day / 2), window: [at(-day), at(31 * day)] },
  next_episode: { item: { bangumi_id: 93 }, kind: 'broadcast', state: 'scheduled', start: at(day) }
}
test('preview expires at the earliest of start, source expiry and coverage end', () => {
  assert.equal(workEpisode(data, 93, now).expires, now + day / 2)
  assert.equal(workEpisode(data, 93, now + day / 2), null)
  assert.equal(workEpisode(data, 94, now), null)
  assert.equal(workEpisode({}, 93, now), null)
  for (const patch of [{status:'stale'}, {precise_ready:false}, {window:[]}, {observed_at:at(day)}]) {
    assert.equal(workEpisode({...data, source:{...data.source,...patch}}, 93, now), null)
  }
})
test('only confirmed future broadcasts within seven days qualify', () => {
  for (const patch of [{state:'conflict'}, {state:'cancelled'}, {start:at(0)}, {start:at(7*day+1)}, {kind:'plan'}]) {
    assert.equal(workEpisode({...data, next_episode:{...data.next_episode,...patch}}, 93, now), null)
  }
})
