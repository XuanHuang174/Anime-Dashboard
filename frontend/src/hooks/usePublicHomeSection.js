import { useEffect, useRef, useState } from 'react'
import api from '../api/api.js'

// Public, bounded reads. A failed module never blocks the rest of the homepage;
// requests are cancelled on leave, with no private-data or response cache.
export default function usePublicHomeSection(section, lazy = false) {
  const ref = useRef(null)
  const [active, setActive] = useState(!lazy)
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
    api.get(`home/${section}/`, { signal: controller.signal, optionalAuth: true, connectionRetry: false })
      .then(response => { if (!controller.signal.aborted) setState({ status: 'ready', data: response.data }) })
      .catch(() => { if (!controller.signal.aborted) setState({ status: 'error', data: null }) })
    return () => controller.abort()
  }, [active, attempt, section])
  return { ...state, ref, retry: () => setAttempt(value => value + 1) }
}
