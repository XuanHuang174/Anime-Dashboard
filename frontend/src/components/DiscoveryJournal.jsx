import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import api from '../api/api.js'
import useSeriesSession, { seriesSession } from '../hooks/useSeriesSession.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import useRecommendationWant from '../hooks/useRecommendationWant.js'
import { createRecommendationWriteGate } from '../utils/recommendationFeedback.js'
import { validateWantResult } from '../utils/recommendationWant.js'
import { notifyRecommendationChange } from '../utils/recommendationReload.js'
import { validateDiscoveryJournal } from '../utils/discovery.js'
import RecommendationPlanProvider from './recommendations/RecommendationPlanProvider.jsx'
import RecommendationPlanEntry from './recommendations/RecommendationPlanEntry.jsx'
import RecommendationCurationProvider from './recommendations/RecommendationCurationProvider.jsx'
import RecommendationCurationEntry from './recommendations/RecommendationCurationEntry.jsx'
import '../styles/recommendations.css'
import '../styles/recommendations-theme.css'

const Journal = createContext(null)
const EMPTY_CLIENT = {}
const labels = { plan: '已想看', watching: '在看', completed: '看过', on_hold: '搁置' }

export default function DiscoveryJournalProvider({ items, children }) {
  const session = useSeriesSession(), login = usePublicSession()
  return <MemberJournal key={session} session={session} authenticated={login.authenticated && !login.checking && session !== 'anonymous'} items={items}>{children}</MemberJournal>
}

function MemberJournal({ session, authenticated, items, children }) {
  const ids = items.map(item => item.bangumi_id).join(',')
  const [revision, refresh] = useState(0), [resource, setResource] = useState(null)
  const current = () => authenticated && session === seriesSession()
  const syncSession = () => {
    // The refresh interceptor may clear tokens in this tab without a native
    // storage event. Announce only the key; never tokens or private values.
    if (session !== seriesSession()) window.dispatchEvent(new StorageEvent('storage', { key: 'anime_journal_access_token' }))
  }
  const client = useMemo(() => authenticated ? { want: async (identity, signal) => {
    if (session !== seriesSession()) throw new Error('登录账号已变化，请重新读取。')
    try {
      const { data } = await api.post(`discovery/${identity}/want/`, {}, { signal, optionalAuth: true, connectionRetry: false })
      if (signal?.aborted || session !== seriesSession()) throw new Error('登录账号已变化，请重新读取。')
      const result = validateWantResult(data, identity)
      notifyRecommendationChange()
      return result
    } finally { syncSession() }
  } } : null, [session, authenticated])
  const gate = useMemo(() => createRecommendationWriteGate({ isCurrent: current }), [session, authenticated])
  const want = useRecommendationWant(client || EMPTY_CLIENT, () => refresh(value => value+1), gate)
  useEffect(() => {
    if (!authenticated || !ids || !current()) { setResource(null); return undefined }
    const controller = new AbortController()
    setResource({ key: ids, status: 'loading' })
    api.get(`discovery/journal/?ids=${ids}`, { signal: controller.signal, optionalAuth: true, connectionRetry: false }).then(({ data }) => {
      if (!controller.signal.aborted && current()) setResource({ key: ids, status: 'ready', rows: validateDiscoveryJournal(data, ids.split(',').map(Number), session) })
    }).catch(error => { if (!controller.signal.aborted && current()) setResource({ key: ids, status: 'error', expired: error.response?.status === 401 }) }).finally(syncSession)
    return () => controller.abort()
  }, [ids, session, authenticated, revision])
  useEffect(() => {
    const check = () => refresh(value => value+1)
    const storage = event => { if (event.key === 'anime-dashboard:recommendation-invalidate:v1') check() }
    window.addEventListener('focus', check); window.addEventListener('storage', storage); window.addEventListener('recommendation-data-changed', check)
    return () => { window.removeEventListener('focus', check); window.removeEventListener('storage', storage); window.removeEventListener('recommendation-data-changed', check) }
  }, [])
  useEffect(() => {
    if (current() && resource?.key === ids && resource.status === 'ready') {
      want.reconcile(Object.values(resource.rows).map(row => ({ bangumiId: row.bangumi_id, watchStatus: row.watch_status })))
    }
  }, [resource, ids, session, authenticated, want.reconcile])
  const state = current() && resource?.key === ids ? resource : null
  const value = { authenticated: current(), state, want, refresh: () => refresh(value => value+1) }
  return <Journal.Provider value={value}><RecommendationPlanProvider key={`${session}:${authenticated}`} client={client}>
    <RecommendationCurationProvider client={client} title="从作品收录到片单">{children}</RecommendationCurationProvider>
  </RecommendationPlanProvider></Journal.Provider>
}

function ActionMenu({children}) {
  const menu=useRef(null)
  useEffect(()=>{const close=e=>{if(menu.current&&!menu.current.contains(e.target))menu.current.open=false};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close)},[])
  return <details className="discovery-action-menu" ref={menu} onToggle={()=>{if(!menu.current?.open)return;const panel=menu.current.querySelector('div');panel.style.transform='';const box=panel.getBoundingClientRect(),width=document.documentElement.clientWidth;panel.style.transform=`translateX(${Math.max(8-box.left,Math.min(0,width-8-box.right))}px)`}} onKeyDown={e=>{if(e.key==='Escape'){menu.current.open=false;menu.current.querySelector('summary')?.focus()}}}><summary>更多操作</summary><div onClick={e=>{if(e.target.closest('button'))menu.current.open=false}}>{children}</div></details>
}

export function DiscoveryJournalAction({ item, detail = false, secondary = false, compact = false }) {
  const context = useContext(Journal), location = useLocation()
  const login = <Link className="discovery-member-login" to="/login" state={{ from: location }}>{detail ? '登录后，给它留一页 ↗' : '登录记下'}</Link>
  if (!context?.authenticated) return login
  const { state, want } = context, row = state?.rows?.[item.bangumi_id], operation = want.operations[item.bangumi_id]
  if (state?.status === 'error') return <span className="discovery-member-error">{state.expired ? login : <button type="button" onClick={context.refresh}>重读手账状态</button>}</span>
  if (!state || state.status !== 'ready') return <button type="button" disabled>读取手账…</button>
  if (!row) return <span>资料已变化，请刷新</span>
  const recordId = row.record_id || operation?.recordId, status = row.watch_status || operation?.watchStatus
  const adapted = { bangumiId: item.bangumi_id, title: item.title, watchStatus: status || null }
  return <div className={`discovery-member-actions${detail ? ' is-detail' : ''}`}>
    {recordId ? <Link className="discovery-owned" to={`/dashboard?record=${recordId}`}>{labels[status] || '已记下'} · 查看手账 ↗</Link>
      : <button type="button" className="discovery-want" disabled={operation?.status === 'adding'} onClick={() => want.add(adapted)} aria-label={`将${item.title}加入想看`}>{operation?.status === 'adding' ? '正在记下…' : '＋ 想看'}</button>}
    {(detail || secondary) && (compact?<ActionMenu><RecommendationPlanEntry item={adapted} disabled={operation?.status === 'adding'} /><RecommendationCurationEntry item={adapted} disabled={operation?.status === 'adding'} /></ActionMenu>:<div className="discovery-member-secondary"><RecommendationPlanEntry item={adapted} disabled={operation?.status === 'adding'} /><RecommendationCurationEntry item={adapted} disabled={operation?.status === 'adding'} /></div>)}
    {operation?.error && <p role="alert">{operation.error.message}<Link to="/dashboard">去手账核对 ↗</Link></p>}
  </div>
}

export function DiscoveryJournalNote({ item }) {
  return <aside className="discovery-journal-note"><span className="discovery-tape" aria-hidden="true" /><small>MY PAGE / 只记在自己的手账</small>
    <h2>给喜欢，留一页。</h2><p>从想看开始，也可以安排观看、收进片单。已有记录会保留。</p>
    <DiscoveryJournalAction item={item} detail />
  </aside>
}
