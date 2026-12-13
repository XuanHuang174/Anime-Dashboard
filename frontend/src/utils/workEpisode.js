// Match airing_schedule.MAX_AGE and the server's observation window.
export function workEpisode(data, work, now = Date.now()) {
  const { source, next_episode: row } = data || {}
  if (!source?.precise_ready || source.status !== 'fresh' || row?.kind !== 'broadcast'
    || row.state !== 'scheduled' || row.item?.bangumi_id !== work) return null
  const observed = Date.parse(source.observed_at)
  const start = Date.parse(row.start)
  const day = 86400000
  if (!Array.isArray(source.window) || source.window.length !== 2) return null
  const [from, until] = source.window
  const expires = Math.min(start, observed + day, Date.parse(until))
  if (!(observed <= now + 300000 && Date.parse(from) <= now && now < expires
    && start < Date.parse(until) && start <= now + 7 * day)) return null
  return { row, expires }
}
