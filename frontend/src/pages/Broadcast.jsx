import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import SeasonHeader from '../components/SeasonHeader.jsx'
import AiringWorkspace from '../components/AiringSchedule.jsx'
import BackToTop from '../components/BackToTop.jsx'
import {airingOptions,focusedAiringDate} from '../utils/airing.js'
import '../styles/season.css'

export default function Broadcast() {
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    let timer
    const tick = () => {
      clearTimeout(timer)
      const now = Date.now()
      setClock(now)
      timer = setTimeout(tick, 60000 - now % 60000)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  const [params] = useSearchParams()
  const date = focusedAiringDate(airingOptions(params),params)
  const season = new URLSearchParams({
    year: date.slice(0, 4),
    quarter: String(Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1),
  })
  for (const key of ['tag', 'type']) {
    if (params.has(key)) season.set(key, params.get(key))
  }
  return <main className="season-page broadcast-page">
    <SeasonHeader seasonTo={`/season?${season}`} />
    <AiringWorkspace clock={clock} />
    <BackToTop theme="memphis" />
  </main>
}
