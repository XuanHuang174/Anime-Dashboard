import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { AIRING_ZONES, airingTime, airingWeek, civilDay } from '../utils/airing.js'
import './BroadcastDates.css'

const weekdays = ['周一','周二','周三','周四','周五','周六','周日']

export default function BroadcastDates({ opts, data, root, selected, jump, update }) {
  const [clock, setClock] = useState(Date.now)
  const [notice, setNotice] = useState('')
  const pending = useRef(null)
  const location = useLocation()
  const days = airingWeek(opts.date)
  const today = civilDay(new Date(clock), opts.tz)
  const month = date => Number(date.slice(5,7))
  const cross = month(days[0]) !== month(days[6])
  useEffect(() => {
    const tick = () => setClock(Date.now())
    const timer = setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])

  useLayoutEffect(() => {
    setNotice('')
    const request = pending.current
    if (!request) return
    if (request.date !== selected) { pending.current = null; return }
    if (!data) return
    pending.current = null
    const section = opts.span === 'week' && root.current.querySelector(`[data-airing-day="${selected}"]`)
    let target = section || root.current.querySelector('.airing-result-heading')
    if (request.now) {
      const now = Date.now()
      const next = data.source.precise_ready && data.results.find(row =>
        row.date === selected && row.state === 'scheduled' && Date.parse(row.start) >= now)
      const index = next ? data.results.indexOf(next) : -1
      if (index >= 0) target = root.current.querySelectorAll('.airing-row')[index]
      else {
        setNotice(data.pages > 1 ? '本页暂无可定位的后续排程，请查看下一页。' : '今天暂无可定位的后续排程。')
        target = root.current.querySelector('.broadcast-now')
      }
    }
    target?.focus({ preventScroll:true })
    target?.scrollIntoView({ block:'start', behavior:'instant' })
  }, [location.key, data, selected, root, opts.span])

  const open = (date, now = false) => {
    pending.current = { date, now }
    if (!now && opts.span === 'week' && data?.results.some(row => row.date === date)) jump(date)
    else update({ span:'day', date })
  }
  return <nav className="broadcast-dates" aria-label="放送日期索引">
    <div className="broadcast-stamp">
      <strong>{month(days[0])}月{cross ? ' → '+month(days[6])+'月' : '放送'}</strong>
      <span>{AIRING_ZONES[opts.tz]} {airingTime(new Date(clock),opts.tz)}</span>
    </div>
    <div className="broadcast-week">
      {days.map((date,i) => {
        const local = opts.span === 'week' && data?.results.some(row => row.date === date)
        const action = local ? '定位本页排程' : '查看单日排程'
        return <button key={date} type="button" aria-pressed={date===selected}
          aria-current={date===today ? 'date' : undefined} title={action}
          aria-label={`${date} ${weekdays[i]} ${date===today?'今天 ':''}${action}`} onClick={()=>open(date)}>
          <span>{date===today?'今天':weekdays[i]}</span>
          <b>{date.slice(8)}</b>
        </button>
      })}
    </div>
    <button type="button" className="broadcast-now" onClick={()=>open(civilDay(new Date(),opts.tz),true)}>
      <i className="fa-solid fa-crosshairs" aria-hidden="true"/> 定位现在
    </button>
    {notice && <small role="status">{notice}</small>}
  </nav>
}
