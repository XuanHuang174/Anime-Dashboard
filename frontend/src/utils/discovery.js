// Only public query intent and reading coordinates. No cached records or tokens.
const positions = new Map()
export const rememberDiscovery = (key, value) => {
  positions.delete(key); positions.set(key, value)
  if (positions.size > 16) positions.delete(positions.keys().next().value)
}
export const discoveryPosition = key => positions.get(key)
export const DISCOVERY_QUICK_TAGS = ['', '日常', '治愈', '喜剧', '校园', '恋爱', '百合', '科幻', '奇幻']
export const distinctOriginalTitle = item => Boolean(item.original && item.original.normalize('NFKC').replace(/[\p{P}\p{Z}\p{S}]/gu, '').toLowerCase() !== item.title.normalize('NFKC').replace(/[\p{P}\p{Z}\p{S}]/gu, '').toLowerCase())
export const DISCOVERY_KEYS = ['q', 'tag', 'year', 'quarter', 'type', 'sort', 'cursor', 'scope', 'release', 'region', 'min_votes']
export function discoveryReturn(value) {
  if (!value || !['/','/discover','/season','/rankings','/pick','/dashboard'].includes(value.pathname) || typeof value.search !== 'string' || /[\u0000-\u001f]/.test(value.search)
    || value.search && !value.search.startsWith('?')) return '/discover'
  if(value.pathname==='/dashboard'&&new URLSearchParams(value.search).get('calendar')!=='1')return '/discover'
  return value.pathname + value.search
}

export function validateDiscovery(data, detailId) {
  const invalid = () => { throw new Error('目录响应格式已变化，请重新读取。') }
  if (data?.version !== 'public-discovery.v1') invalid()
  const validItem = item => item && Number.isInteger(item.bangumi_id) && item.bangumi_id > 0 && item.bangumi_id <= 2147483647
    && ['title', 'original', 'season', 'type', 'cover', 'href'].every(key => typeof item[key] === 'string')
    && (item.can_explore === undefined || typeof item.can_explore === 'boolean')
    && item.href === `/discover/${item.bangumi_id}` && Array.isArray(item.tags) && item.tags.every(tag => typeof tag === 'string')
    && (item.score === null || typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= 10)
    && ['rating_count', 'collection_count'].every(key => item[key] == null || Number.isInteger(item[key]) && item[key] >= 0 && item[key] <= 2147483647)
    && (item.release === undefined || typeof item.release === 'string' && item.release.length <= 10)
    && (item.release_state === undefined || ['unknown', 'upcoming', 'uncertain', 'released'].includes(item.release_state))
  if (detailId !== undefined) {
    if (!validItem(data.item) || data.item.bangumi_id !== detailId || typeof data.item.synopsis !== 'string' || data.item.synopsis.length > 20000
      || data.item.source_url !== `https://bgm.tv/subject/${detailId}`) invalid()
  } else if (!Array.isArray(data.results) || data.results.length > 24 || !data.results.every(validItem)
    || !['next', 'previous'].every(key => data[key] === null || typeof data[key] === 'string')
    || !['tags', 'types'].every(key => Array.isArray(data.filters?.[key]) && data.filters[key].every(value => typeof value === 'string'))) invalid()
  return data
}

export function validateDiscoveryJournal(data, ids, session) {
  if (data?.version !== 'discovery-journal.v1' || !Number.isSafeInteger(data.owner_id) || data.owner_id < 1 || session !== `subject:${data.owner_id}`
      || !Array.isArray(data.results) || data.results.length > ids.length) throw new Error('手账状态归属不一致，请重新登录。')
  const rows = {}
  for (const row of data.results) {
    if (!ids.includes(row.bangumi_id) || rows[row.bangumi_id] || !(row.record_id === null && row.watch_status === null
        || Number.isSafeInteger(row.record_id) && row.record_id > 0 && ['plan', 'watching', 'completed', 'on_hold'].includes(row.watch_status))) throw new Error('手账状态不完整，请重新读取。')
    rows[row.bangumi_id] = row
  }
  return rows
}
