import { useState } from 'react'
import { useJournalPageState } from './DiscoveryJournal.jsx'
import { ENTRY_STATES } from '../utils/discoveryEntry.js'
import { publicRankingPath, RANKING_SCOPES } from '../utils/rankings.js'

export function RankingShare({ intent }) {
  const [status, setStatus] = useState('idle')
  const url = new URL(publicRankingPath(intent), window.location.origin).href
  async function copy() {
    setStatus('copying')
    try {
      await navigator.clipboard.writeText(url)
      setStatus('copied')
    } catch {
      setStatus('manual')
    }
  }
  return <>
    <button type="button" className="ranking-share" onClick={copy} disabled={status==='copying'}
      title="仅分享公共条件，从第一页打开">
      <span aria-live="polite">{status==='copied' ? '✓ 已复制公共链接' : '复制公共链接'}</span>
    </button>
    {status==='manual' && <label className="ranking-manual">请手动复制公共链接
      <input readOnly value={url} onFocus={e=>e.target.select()}/>
    </label>}
  </>
}

export function RankingFootprint({ mine, update, loading }) {
  const state = useJournalPageState()
  const counts = { plan:0, watching:0, completed:0, on_hold:0 }
  if(state?.status==='ready') {
    for(const row of Object.values(state.rows)) {
      if(Object.hasOwn(counts,row.watch_status)) counts[row.watch_status]++
    }
  }
  return <aside className="ranking-footprint" aria-label="我的本页足迹" aria-hidden={loading}>
    <strong>本页足迹 <small>仅自己可见</small></strong>
    <span role="status">
      {state?.status==='ready' ? Object.entries(ENTRY_STATES).map(([key,label])=>
        <span key={key}>{label} <b>{counts[key]}</b></span>
      ) : state?.status==='error' ? '手账状态暂不可用' : '正在核对手账…'}
    </span>
    {mine && <button type="button" disabled={loading} onClick={()=>update({mine:''})}>
      {RANKING_SCOPES[mine]} · 返回公共榜单 ↗
    </button>}
  </aside>
}
