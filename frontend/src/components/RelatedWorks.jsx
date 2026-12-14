import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import api from '../api/api.js'
import { validateDiscovery } from '../utils/discovery.js'
import { relatedWorks } from '../utils/relatedWorks.js'
import { DiscoveryPoster } from '../pages/Discover.jsx'
import '../styles/related-works.css'

// Store only the public link to refocus on Back, never response bodies.
const anchors = new Map()

export default function RelatedWorks({ item, origin, trail }) {
  const root = useRef(null)
  const { key } = useLocation()
  const [attempt, retry] = useState(0)
  const [rows, setRows] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setRows(null)
      try {
        // At most one fallback for sparse topics.
        for (const tag of item.tags.slice(0, 2)) {
          const response = await api.get('discovery/?' + new URLSearchParams({tag}), {
            signal, optionalAuth: true, connectionRetry: false
          })
          if (signal.aborted) return
          const matches = relatedWorks(item, validateDiscovery(response.data).results, trail)
          if (matches.length) { setRows(matches); return }
        }
        setRows([])
      } catch {
        if (!signal.aborted) setRows(false)
      }
    }
    let observer
    if (anchors.has(key) || attempt || !window.IntersectionObserver) load()
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); load() }
      }, { rootMargin: '480px' })
      observer.observe(root.current)
    }
    return () => { observer?.disconnect(); controller.abort() }
  }, [item, key, trail, attempt])

  useEffect(() => {
    if (rows === null || !anchors.has(key)) return
    const id = anchors.get(key)
    anchors.delete(key)
    if (document.activeElement !== document.body) return
    const target = root.current.querySelector('[data-related="' + id + '"]') || root.current
    target.focus({ preventScroll: true })
    target.scrollIntoView({block:'center', behavior:'instant'})
  }, [key, rows])

  return <div ref={root} tabIndex={-1} className="related-works" aria-label="同题材作品" role="group">
    {rows === null ? <><span role="status" className="discovery-sr">正在查找同题材作品</span>
      {[1,2,3].map(i => <div key={i} aria-hidden="true" className="related-placeholder" />)}</>
      : rows === false ? <button type="button" onClick={() => retry(n => n+1)}>同题材作品暂未读取，重试 ↻</button>
      : rows.map(({work,common}) => <Link key={work.bangumi_id} data-related={work.bangumi_id}
        to={work.href} state={{ discoveryReturn: origin, workTrail: [...trail, item.bangumi_id].slice(-12) }}
        onClick={e => {
          if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
          anchors.set(key, work.bangumi_id)
          if (anchors.size > 16) anchors.delete(anchors.keys().next().value)
        }}>
        <DiscoveryPoster item={work} />
        <span className="related-copy">
          <small>同为{common.slice(0,2).join(' / ')}</small>
          <strong>{work.title}</strong>
          <span>{[work.release || work.season, work.type].filter(Boolean).join(' · ')}</span>
        </span>
        <span aria-hidden="true">↗</span>
      </Link>)}
  </div>
}
