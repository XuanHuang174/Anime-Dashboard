// Prefer more shared topics, preserving catalog order for ties.
export function relatedWorks(item, rows, trail) {
  const seen = new Set([item.bangumi_id, ...trail])
  const tags = [...new Set(item.tags)]
  const matches = []
  for (const work of rows) {
    if (seen.has(work.bangumi_id)) continue
    const common = tags.filter(tag => work.tags.includes(tag))
    if (!common.length) continue
    seen.add(work.bangumi_id)
    matches.push({ work, common })
  }
  return matches.sort((a,b) => b.common.length - a.common.length).slice(0, 3)
}
