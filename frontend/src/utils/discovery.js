// Only public query intent and reading coordinates. No cached records or tokens.
const positions = new Map()
export const rememberDiscovery = (key, value) => {
  positions.delete(key); positions.set(key, value)
  if (positions.size > 16) positions.delete(positions.keys().next().value)
}
export const discoveryPosition = key => positions.get(key)
export const DISCOVERY_KEYS = ['q', 'tag', 'year', 'quarter', 'type', 'sort', 'cursor']
export function discoveryReturn(value) {
  if (!value || value.pathname !== '/discover' || typeof value.search !== 'string' || /[\u0000-\u001f]/.test(value.search)
    || value.search && !value.search.startsWith('?')) return '/discover'
  return '/discover' + value.search
}

export function validateDiscovery(data, detailId) {
  const invalid = () => { throw new Error('目录响应格式已变化，请重新读取。') }
  if (data?.version !== 'public-discovery.v1') invalid()
  const validItem = item => item && Number.isInteger(item.bangumi_id) && item.bangumi_id > 0 && item.bangumi_id <= 2147483647
    && ['title', 'original', 'season', 'type', 'cover', 'href'].every(key => typeof item[key] === 'string')
    && item.href === `/discover/${item.bangumi_id}` && Array.isArray(item.tags) && item.tags.every(tag => typeof tag === 'string')
    && (item.score === null || typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= 10)
  if (detailId !== undefined) {
    if (!validItem(data.item) || data.item.bangumi_id !== detailId || typeof data.item.synopsis !== 'string' || data.item.synopsis.length > 20000
      || data.item.source_url !== `https://bgm.tv/subject/${detailId}`) invalid()
  } else if (!Array.isArray(data.results) || data.results.length > 24 || !data.results.every(validItem)
    || !['next', 'previous'].every(key => data[key] === null || typeof data[key] === 'string')
    || !['tags', 'types'].every(key => Array.isArray(data.filters?.[key]) && data.filters[key].every(value => typeof value === 'string'))) invalid()
  return data
}
