import { useEffect, useRef, useState } from 'react'
import api from '../api/api.js'
import { useLocation } from 'react-router-dom'
import { homePosition, lastHomePosition } from '../utils/homeScroll.js'

// Public, bounded reads. A failed module never blocks the rest of the homepage;
// requests are cancelled on leave, with no private-data or response cache.
export default function usePublicHomeSection(section, lazy = false) {
  const location = useLocation()
  const params = new URLSearchParams(location.search)
  const preview = params.get('home_preview') === '1'
  const revision = params.get('revision') || '0'
  const eager = preview || Boolean(homePosition(location.key) || location.state?.restoreHome && lastHomePosition())
  const ref = useRef(null)
  const [active, setActive] = useState(!lazy || eager)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ status: 'loading', data: null })
  useEffect(() => {
    if (active) return undefined
    if (!window.IntersectionObserver) { setActive(true); return undefined }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setActive(true); observer.disconnect() }
    }, { rootMargin: '350px' })
    if (ref.current) observer.observe(ref.current)
    return () => observer.disconnect()
  }, [active])
  useEffect(() => {
    if (!active) return undefined
    const controller = new AbortController()
    setState({ status: 'loading', data: null })
    api.get(preview ? `home/editorial/preview/${section}/` : `home/${section}/`, { signal: controller.signal, optionalAuth: true, connectionRetry: false,
      params: preview ? { revision } : undefined })
      .then(response => { if (!controller.signal.aborted) setState({ status: 'ready', data: response.data }) })
      .catch(() => { if (!controller.signal.aborted) setState({ status: 'error', data: null }) })
    return () => controller.abort()
  }, [active, attempt, section, preview, revision])
  return { ...state, ref, retry: () => setAttempt(value => value + 1) }
}
