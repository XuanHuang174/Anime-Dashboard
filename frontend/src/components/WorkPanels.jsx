import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { WorkAiring } from './AiringSchedule.jsx'
import { workEpisode } from '../utils/workEpisode.js'
import { airingTime } from '../utils/airing.js'
import '../styles/work-panels.css'

const Series = lazy(() => import('./recommendations/SeriesSummary.jsx'))
const Credits = lazy(() => import('./recommendations/CreditsSummary.jsx'))
const sections = { airing: '放送安排', series: '系列作品', credits: '人物与制作' }

export function NextEpisode({ data, work, onOpen }) {
  const [, refresh] = useState(0)
  const next = workEpisode(data, work)
  const expires = next?.expires
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => refresh(n => n + 1), Math.max(0, expires - Date.now()) + 1)
    return () => clearTimeout(timer)
  }, [expires])
  if (!next) return null
  const { row } = next
  return <button type="button" className="work-upcoming" onClick={onOpen}>
    <strong>第 {row.episode} 集</strong>
    <time dateTime={row.start}>{row.date.slice(5)} {airingTime(row.start, 'Asia/Shanghai')} 预计放送</time>
    <small>北京时间 · 日本电视排程{row.changed && ' · 时刻有调整'}</small>
    <span aria-hidden="true">↓</span>
  </button>
}

export default function WorkPanels({ item, airing, authenticated, checking, active, select, controls }) {
  const location = useLocation()
  const label = sections[active]
  const Summary = active === 'series' ? Series : Credits
  return <div className="discovery-detail-body work-panels" ref={controls}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !active || event.defaultPrevented || event.target.closest('dialog, details[open]')) return
      controls.current.querySelector('[aria-expanded="true"]').focus()
      select(null)
    }}>
    <div className="work-switches" role="group" aria-label="作品资料">
      {Object.entries(sections).map(([key, title]) => <button type="button" key={key}
        id={'show-' + key} aria-expanded={active === key} aria-controls="work-panel"
        onClick={() => select(active === key ? null : key)}>
        {title}<span aria-hidden="true">{active === key ? '−' : '＋'}</span>
      </button>)}
    </div>
    <div id="work-panel" hidden={!active} role="region" aria-labelledby={active ? 'show-' + active : undefined}>
      {active && <div key={active} className="work-panel-content">
        {active === 'airing' ? <WorkAiring item={item} state={airing} />
          : checking ? <p role="status">正在确认登录状态…</p>
          : !authenticated ? <Link className="work-panel-login" to="/login" state={{ from: location }}>登录后查看{label} ↗</Link>
          : <Suspense fallback={<p role="status">正在读取{label}…</p>}>
            <Summary bangumiId={item.bangumi_id} disabledFallback={<p role="status">{label}暂未开放。</p>} />
          </Suspense>}
      </div>}
    </div>
  </div>
}
