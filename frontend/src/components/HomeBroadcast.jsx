import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import api from '../api/api.js'
import useAiring from '../hooks/useAiring.js'
import { airingTime, civilDay, shiftDay } from '../utils/airing.js'
import { validateSeason } from '../utils/season.js'
import HomeBoardSkeleton from './HomeBoardSkeleton.jsx'
import './HomeBroadcast.css'

const zone = 'Asia/Shanghai'
const days = ['今天', '明天', '后天']
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay() || 7
const lastDays = new Map()

function WeekdayReference({ date, reason, renderRows }) {
  const day = weekday(date)
  const [items, setItems] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api.get('season/?view=week&day=' + day, {
      signal: controller.signal, optionalAuth: true, connectionRetry: false
    }).then(({ data }) => {
      if (controller.signal.aborted) return
      const { calendar, options, results } = validateSeason(data)
      setItems(calendar.available_for_selection && options.view === 'week' && options.day === day
        ? results.filter(item => item.source_weekday === day && !['conflict', 'cancelled', 'unobserved'].includes(item.airing?.status))
          .slice(0, 3).map(item => ({ item, key: item.bangumi_id }))
        : [])
    }).catch(() => { if (!controller.signal.aborted) setItems(false) })
    return () => controller.abort()
  }, [day, attempt])
  if (items === false) return <p>星期表读取失败。<button onClick={() => { setItems(null); retry(n => n + 1) }}>重试</button></p>
  if (!items) return <HomeBoardSkeleton label="正在核对来源星期表" />
  return <><p>{reason} · {items.length ? '仅供星期参考，不代表当天播出' : '暂无可用星期参考'}</p>{items.length > 0 && renderRows(items)}</>
}

export default function HomeBroadcast() {
  const { key, search } = useLocation()
  const [offset, setOffset] = useState(() => lastDays.get(key) ?? 0)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, 30000)
    window.addEventListener('focus', tick)
    return () => { clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [])
  const today = civilDay(new Date(now))
  const date = shiftDay(today, offset)
  const query = new URLSearchParams({ span: 'day', date, tz: zone }).toString()
  const { status, data, reload, checking, warning } = useAiring(query)
  const source = data?.source
  const observed = Date.parse(source?.observed_at)
  const expired = source?.status === 'stale' || now - observed > 86400000
  const precise = source?.precise_ready && !expired && Number.isFinite(observed)
  const valid = data?.period_start === date && data.period_end === shiftDay(date, 1) && data.options.tz === zone
  const events = data?.results.filter(row => row.date === date && ['scheduled', 'elapsed'].includes(row.state)
    && civilDay(new Date(row.start)) === date) ?? []
  const upcoming = events.filter(row => row.state === 'scheduled' && Date.parse(row.start) > now)
  const rows = upcoming.length ? upcoming.slice(0, 3) : events.slice(-3)
  const origin = { pathname: '/', search, key, index: window.history.state?.idx }

  function choose(index) {
    lastDays.set(key, index)
    if (lastDays.size > 12) lastDays.delete(lastDays.keys().next().value)
    setOffset(index)
  }

  function renderRows(entries) {
    return <div className="hb-list">{entries.map(({ item, start, episode, changed, key }) =>
      <Link key={key} to={item.href} state={{ discoveryReturn: origin }}>
        <b>{start ? airingTime(start, zone) : '周' + '一二三四五六日'[weekday(date) - 1]}</b>
        <span><strong title={item.title}>{item.title}</strong>
          <small>{start ? '第 ' + episode + ' 集 · ' + (upcoming.length ? '预计放送' : '已到预计时间') + (changed ? ' · 有调整' : '') : '来源星期参考'}</small>
        </span><i aria-hidden="true">↗</i>
      </Link>)}</div>
  }

  return <section className="public-home-section home-board home-broadcast" aria-labelledby="home-broadcast-title">
    <div className="hb-head">
      <h2 id="home-broadcast-title"><i className="fa-solid fa-tower-broadcast" aria-hidden="true" /> 近日放送</h2>
      <div role="group" aria-label="选择放送日期">{days.map((label, i) =>
        <button type="button" key={label} aria-pressed={offset === i} onClick={() => choose(i)}>{label}</button>)}</div>
    </div>
    <div className="hb-body" aria-live="polite">
      {status === 'loading' ? <HomeBoardSkeleton label="正在读取放送日程" />
        : !valid ? <p>放送日程暂时无法读取。<button onClick={reload}>重试</button></p>
        : !precise ? <WeekdayReference key={date} date={date} reason={expired ? '分集来源已过期' : '分集排程暂不可用'} renderRows={renderRows} />
        : rows.length ? renderRows(rows)
        : <p>{data.count ? '排程有变动，请在完整日程核对。' : '这一天暂未收录分集排程。'}</p>}
    </div>
    <div className="hb-foot">
      <span>{date.slice(5).replace('-', '/')} · 北京时间 · 日本电视排程，不代表平台上线
        {status === 'loading' && <span className="hb-time-placeholder" aria-hidden="true" />}
        {valid && Number.isFinite(observed) && ' · 核对于 ' + civilDay(new Date(observed)).slice(5).replace('-', '/') + ' ' + airingTime(observed, zone)}</span>
      <button className="hb-refresh" type="button" disabled={checking||status==='loading'} onClick={reload}
        aria-label="刷新近日放送" title="刷新近日放送">{warning?'校对失败，重试':checking?'校对中…':'↻'}</button>
      <Link to={'/season?view=week&' + query}>完整放送日程 ↗</Link>
    </div>
  </section>
}
