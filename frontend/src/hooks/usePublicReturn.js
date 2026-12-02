import { createContext, useContext, useEffect, useState } from 'react'
import api from '../api/api.js'
import { getAccessToken } from '../auth/tokenStorage.js'

// Public pages remain public if a saved login has expired. A successful profile
// read (including normal token refresh) confirms where the return action leads.
export const PublicSessionContext = createContext(null)

export function usePublicSession() {
  const shared = useContext(PublicSessionContext)
  const [session, setSession] = useState({ authenticated: false, checking: Boolean(getAccessToken()) })
  useEffect(() => {
    if (shared !== null) return undefined
    let request
    const check = () => {
      request?.abort()
      if (!getAccessToken()) { setSession({ authenticated: false, checking: false }); return }
      request = new AbortController()
      const current = request
      api.get('user/profile/', { signal: current.signal, optionalAuth: true }).then(() => {
        if (!current.signal.aborted) setSession({ authenticated: true, checking: false })
      }).catch(() => { if (!current.signal.aborted) setSession({ authenticated: false, checking: false }) })
    }
    const onStorage = event => {
      if (event.key === null || ['anime_journal_access_token', 'anime_journal_refresh_token'].includes(event.key)) check()
    }
    check()
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', check)
    return () => { request?.abort(); window.removeEventListener('storage', onStorage); window.removeEventListener('focus', check) }
  }, [shared !== null])
  return shared ?? session
}

export default function usePublicReturn() {
  const { authenticated } = usePublicSession()
  return authenticated ? { path: '/dashboard', label: '返回我的手账' } : { path: '/', label: '返回首页' }
}
