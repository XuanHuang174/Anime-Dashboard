const fields = ['tag', 'year', 'quarter', 'type', 'region', 'release', 'min_votes']
export const quarters = ['冬季 1–3月', '春季 4–6月', '夏季 7–9月', '秋季 10–12月']
export const releases = { released: '已放送', upcoming: '待播', all: '不限状态' }
export const regions = { any: '不限地区', unknown: '地区待补充' }

// Keep implicit defaults out of the URL so a later search/scope change can
// still use its own defaults. The response policy remains authoritative.
export function catalogFilters(params, scope, query) {
  const curated = scope === 'curated'
  const defaults = {
    tag: '', year: '', quarter: '', type: '', region: curated ? '日本' : 'any',
    release: curated ? 'released' : 'all', min_votes: curated && !query ? '100' : '0',
  }
  const values = Object.fromEntries(fields.map(key => [key, params.get(key) || defaults[key]]))
  if (values.release === 'upcoming' && !params.has('min_votes')) values.min_votes = '0'
  return { defaults, values }
}

export function filterChanges(values, defaults, sort) {
  const changes = {}
  for (const key of fields) {
    const fallback = key === 'min_votes' && values.release === 'upcoming' ? '0' : defaults[key]
    changes[key] = values[key] === fallback ? '' : values[key]
  }
  if (values.release === 'upcoming' && (!sort || sort === 'merit' || sort === 'score')) {
    changes.sort = 'newest'
  }
  return changes
}

export function activeFilters(values, defaults) {
  const labels = {
    year: values.year + ' 年', quarter: quarters[Number(values.quarter) - 1]?.slice(0, 2),
    region: regions[values.region], release: releases[values.release],
    min_votes: values.min_votes === '0' ? '不限评分人数' : '≥ ' + values.min_votes + ' 人评分',
  }
  const changes = filterChanges(values, defaults)
  return fields.filter(key => changes[key]).map(key => ({ key, label: labels[key] || values[key] }))
}
