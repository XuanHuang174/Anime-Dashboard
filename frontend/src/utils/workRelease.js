import { SEASON_NAMES } from './season.js'

// The catalog season may be a projected month. Only source_release supplies a day.
export function workRelease({ release, season, year }) {
  const match = /^([1-9]\d{3})(?:-(0?[1-9]|1[0-2])(?:-(0?[1-9]|[12]\d|3[01]))?)?$/.exec(release || season)
  if (!match) return { label: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year + '年' : '放送时间待补充' }
  const [, y, m, d] = match
  if (!m) return { label: y + '年' }
  const quarter = SEASON_NAMES[Math.floor((Number(m) - 1) / 3) * 3 + 1]
  const day = release && d && Number(d) <= new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate() ? Number(d) + '日' : ''
  return { label: y + '年' + Number(m) + '月' + day, quarter }
}
