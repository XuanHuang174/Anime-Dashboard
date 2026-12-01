// Synthetic fixture only: no real accounts, API, media, or writes.
import React, { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Route } from 'react-router-dom'
import SeriesNavigation from '../../src/router/SeriesNavigation.jsx'
import CreditsExplorer from '../../src/pages/CreditsExplorer.jsx'
import SeriesRelations from '../../src/pages/SeriesRelations.jsx'
import CreditsSummary from '../../src/components/recommendations/CreditsSummary.jsx'
import CreditsEntry from '../../src/components/recommendations/CreditsEntry.jsx'
import DetailModal from '../../src/components/DetailModal.jsx'
import RecommendationDialog from '../../src/components/recommendations/RecommendationDialog.jsx'
import { createRecommendationClient } from '../../src/api/recommendationClient.js'
import api from '../../src/api/api.js'
import { creditsCapability, creditsCommon, creditsSummary, creditsSearch, creditsPage, creditsDetail } from './creditsContract.js'
import { CREDIT_DEFAULTS } from '../../src/utils/recommendationCredits.js'
import {creatorFollow,creatorWorkspace,creatorFollows} from './creatorContract.js'
import {activityRow,creatorActivity,activityPreferences} from './creatorActivityContract.js'
import explorationContract from './recommendationExplorationContract.json'
import { annotations } from './seriesExplorationContract.js'
import { seriesPage, seriesDetail } from './seriesContract.js'
import { adultScope, scope as safeScope } from './explorationContract.js'
import '../../src/index.css'
localStorage.setItem('anime_journal_access_token', 'synthetic-13d-only')
let revision = 1, closed = false, failNext = false
let followRevision=0
let activityRevision=0,notificationsEnabled=false,activityGeneration=0
const activityRows=[],activitySnapshots=new Map()
const activityStamp=()=>`${activityRevision}:${activityGeneration}:${followRevision}:${closed}`
const follows=new Map(Array.from({length:24},(_,i)=>{const id=i===0?201:i===23?999:900+i;return [`studio:${id}`,{...creatorFollow(id),note:i===0?'年度力推':'本机合成备注',created_at:`2026-11-${String(24-i).padStart(2,'0')}T10:00:00Z`,public_profile:id===999?null:{name:i===0?'合成制作公司 · 星河':`合成关注 ${id}`,image_url:null}}]}))
function followKey(path){const match=path.match(/(?:entities|follows)\/(voice_actor|studio)\/(\d+)/);return match?`${match[1]}:${match[2]}`:null}
function editFollow(path,body,action){
  if(body.revision!==followRevision)throw {response:{status:409,data:{detail:'synthetic version conflict'}}}
  const key=followKey(path),[kind,id]=key.split(':'),old=follows.get(key)
  if(action==='delete'){follows.delete(key);followRevision++;return {contract_version:'creators.follows.v1',revision:followRevision,follow:null}}
  const row={...(old||creatorFollow(Number(id),kind)),...body,created_at:old?.created_at||new Date().toISOString(),public_profile:old?.public_profile||{name:creatorWorkspace(kind,Number(id)).profile.name,image_url:null}}
  delete row.revision;follows.set(key,row);followRevision++;return {contract_version:'creators.follows.v1',revision:followRevision,follow:row}
}
const calls = [], queries = new Map()
const owned = new Map([[101, 'completed'], [102, 'watching'], [103, 'on_hold'], [104, 'plan']]), actions = new Map()
const wait = signal => new Promise((resolve, reject) => { const timer = setTimeout(resolve, 130)
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }, { once: true }) })
const transport = { get: async (path, config = {}) => {
  calls.push(path); await wait(config.signal)
  if (closed && path.includes('/credits/')) throw { response: { status: 503, data: { code: 'credits_disabled' } } }
  if (failNext && path.includes('/credits/')) { failNext = false; throw { response: { status: 409, data: { code: 'credits_snapshot_changed' } } } }
  const params = config.params || {}, scope = params.content_scope || 'safe'
  let data
  const refresh={refresh_revision:`${revision}:${followRevision}:${activityStamp()}:${closed}`,refresh_valid_until:null}
  if (path === 'recommendations/capabilities/') data = { exploration: { ...explorationContract.capabilities,
    series_exploration: { enabled: true, policy_version: 'series-explore.direct.v2' } }, credits: { ...creditsCapability, voice_actor: !closed, studio: !closed } }
  else if(path==='recommendations/creators/refresh/')data={contract_version:'creators.refresh.v1',...refresh,content_scope_context:scope==='safe'?safeScope:adultScope}
  else if(path==='recommendations/creators/activity/preferences/')data=activityPreferences(activityRevision,notificationsEnabled)
  else if(path==='recommendations/creators/activity/'){
    const kind=params.kind||'all',status=params.status||'all',old=params.snapshot&&activitySnapshots.get(params.snapshot)
    if(params.snapshot&&(!old||old.stamp!==activityStamp()||old.kind!==kind||old.status!==status))throw {response:{status:409,data:{code:'credits_snapshot_changed'}}}
    const rows=activityRows.filter(row=>!closed&&follows.has(`${row.kind}:${row.person_id}`)&&(kind==='all'||row.kind===kind)&&(status==='all'||!row.is_read))
    data=creatorActivity(rows,params,scope,activityRevision,notificationsEnabled);data.snapshot=`synthetic:${activityStamp()}:${kind}:${status}`
    activitySnapshots.set(data.snapshot,{stamp:activityStamp(),kind,status,ids:rows.map(row=>row.id)})
  }
  else if(path==='recommendations/creators/follows/workspace/'){
    if(params.revision!==undefined&&params.revision!==followRevision)throw {response:{status:409,data:{detail:'synthetic changed'}}}
    const rows=[...follows.values()].map(row=>({...row,public_profile:closed?null:row.public_profile})).filter(row=>(!params.kind||row.kind===params.kind)&&(!params.pinned||row.pinned===(params.pinned==='true'))&&(!params.q||[row.note,row.person_id,row.public_profile?.name||''].some(v=>String(v).includes(params.q))))
      .sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.created_at.localeCompare(a.created_at))
    data=creatorFollows(rows,params,scope,followRevision,follows.size)
  }else if(path.startsWith('recommendations/creators/follows/'))data={contract_version:'creators.follows.v1',revision:followRevision,follow:follows.get(followKey(path))||null}
  else if(/credits\/entities\/.*\/workspace\/$/.test(path)){
    const [,kind,id]=path.match(/entities\/(voice_actor|studio)\/(\d+)/);data=creatorWorkspace(kind,Number(id),scope)
    data.follow_revision=followRevision;data.follow=follows.get(`${kind}:${id}`)||null
  }
  else if (path === 'recommendations/series/annotations/') {
    data = { ...annotations(params.ids.split(',').map(Number)), content_scope_context: scope === 'safe' ? safeScope : adultScope }
    data.results.forEach(row => row.facts.forEach(fact => { fact.source_id = 1 }))
  }
  else if (/recommendations\/series\/\d+\/items\//.test(path)) {
    const [source, target] = path.match(/series\/(\d+)\/items\/(\d+)/).slice(1).map(Number)
    data = seriesDetail(mockSeries(source, scope), target)
  } else if (/recommendations\/series\/\d+\//.test(path)) data = mockSeries(Number(path.split('/')[2]), scope)
  else if (path === 'recommendations/eligibility/') data = { contract_version: 'recommendations.eligibility.session.v1',
    policy_version: 'eligibility.session.v1', effective_status: 'not_requested', authorization_source: 'none',
    manual_authorization_valid: false, eligibility_version: 0, age_assurance_status: 'not_performed', can_apply: false,
    adult_access_allowed: true, serving_integration: true, effective_scope: 'safe', decision_message: '', valid_until: null, eligibility_revision: 'a'.repeat(64) }
  else if (path === 'recommendations/context/') data = { ...creditsCommon('record', scope) }
  else if (path === 'recommendations/credits/search/') {
    data = creditsSearch(params.kind, scope); if (params.q === '不存在') data.results = []
  } else if (/credits\/record\//.test(path)) data = { ...creditsCommon('record', scope), record_id: 9, identity_state: 'linked', bangumi_id: 1 }
  else if (/credits\/subjects\//.test(path)) data = creditsSummary(Number(path.split('/').at(-2)), params.expanded === 'true', scope)
  else if (/credits\/entities\/.*\/items\//.test(path)) {
    const row = actions.get(params.context)
    if (!row) throw { response: { status: 409, data: { code: 'credits_snapshot_changed' } } }
    const [, kind, person] = path.match(/entities\/(voice_actor|studio)\/(\d+)/)
    data = creditsDetail({ ...row, watch_status: owned.get(row.bangumi_id) || null }, kind, Number(person), scope)
  } else if (/credits\/entities\//.test(path)) {
    const [kind, identity] = path.match(/entities\/(voice_actor|studio)\/(\d+)/).slice(1)
    const previous = params.cursor ? queries.get(params.cursor) : null
    const options = previous ? previous.options : { ...CREDIT_DEFAULTS, ...params }
    delete options.content_scope
    if (!options) throw Error('Invalid fixture cursor')
    const offset = params.cursor ? Number(params.cursor.split(':')[1]) : 0
    const expires = previous?.expires || Math.floor(Date.now() / 1000) + 900
    const total = scope === 'safe' ? 25 : 26
    const all = [0, 12, 24].flatMap(start => creditsPage({ kind, person: Number(identity), offset: start, options, contentScope: scope, count: total, expires }).results)
      .map(row => ({ ...row, watch_status: owned.get(row.bangumi_id) || null }))
      .filter(row => !(options.hide_recorded && row.watch_status) && (options.view !== 'completed' || row.watch_status === 'completed')
        && row.score >= options.min_score && (options.max_score_exclusive ? row.score > 0 && row.score < options.max_score : row.score <= options.max_score)
        && (options.type === 'all' || row.status_type === options.type)
        && (!options.year_from || Number(row.season.slice(0, 4)) >= options.year_from) && (!options.year_to || Number(row.season.slice(0, 4)) <= options.year_to))
    data = creditsPage({ kind, person: Number(identity), offset, options, contentScope: scope, count: all.length, expires })
    data.results = all.slice(offset, offset + 12)
    data.results.forEach(row => actions.set(row.action_context, row))
    if (data.next_cursor) queries.set(data.next_cursor, { options, expires })
  } else data = { results: [], count: 0 }
  data.credits_revision = revision
  if(['creators.workspace.v1','creators.follows.workspace.v1','creators.activity.v1'].includes(data.contract_version))Object.assign(data,refresh)
  return { data }
}, post: async (path, body, config = {}) => {
  calls.push(path); await wait(config.signal)
  if(path==='recommendations/creators/activity/'){
    const snapshot=activitySnapshots.get(body.snapshot)
    if(!snapshot||snapshot.stamp!==activityStamp())throw {response:{status:409,data:{code:'credits_snapshot_changed'}}}
    const ids=body.action==='read_all'?snapshot.ids:[body.publication_id]
    activityRows.forEach(row=>{if(ids.includes(row.id))row.is_read=body.action!=='unread'})
    activityRevision++;return {data:{contract_version:'creators.activity.mark.v1',processed:ids.length,revision:activityRevision}}
  }
  if(path.endsWith('/follow/'))return {data:editFollow(path,body,'create')}
  if (closed) throw { response: { status: 503, data: { code: 'credits_disabled' } } }
  if (path.startsWith('recommendations/series/')) {
    const identity = Number(path.match(/items\/(\d+)/)[1]), existing = owned.has(identity)
    owned.set(identity, owned.get(identity) || 'plan')
    return { data: { contract_version: 'recommendations.want.v1', bangumi_id: identity, anime_id: identity + 1000, record_id: identity + 2000,
      created: !existing, outcome: existing ? 'existing' : 'created', watch_status: owned.get(identity), content_rating: 'non_adult' } }
  }
  const row = actions.get(config.params?.context)
  if (!row) throw { response: { status: 409, data: { code: 'credits_snapshot_changed' } } }
  const existing = owned.has(row.bangumi_id)
  if (!existing) owned.set(row.bangumi_id, 'plan')
  return { data: { ...creditsCommon('want', config.params?.content_scope), contract_version: 'recommendations.want.v1',
    bangumi_id: row.bangumi_id, anime_id: row.bangumi_id + 1000, record_id: row.bangumi_id + 2000,
    content_rating: row.content_rating, created: !existing, outcome: existing ? 'existing' : 'created', watch_status: owned.get(row.bangumi_id) } }
},patch:async(path,body,config={})=>{await wait(config.signal);if(path==='recommendations/creators/activity/preferences/'){
  if(body.revision!==activityRevision)throw {response:{status:409,data:{code:'credits_snapshot_changed'}}};notificationsEnabled=body.notifications_enabled;activityRevision++;return {data:activityPreferences(activityRevision,notificationsEnabled)}
}return {data:editFollow(path,body,'update')}},
  delete:async(path,config={})=>{await wait(config.signal);return {data:editFollow(path,config.data,'delete')}} }
function mockSeries(source, scope) {
  const data = seriesPage({ source })
  data.selected_seed = { ...data.selected_seed, watch_status: owned.get(source) || null, record_state: owned.has(source) ? 'linked' : 'no_confirmed_record' }
  data.results = data.results.map(row => ({ ...row, watch_status: owned.get(row.bangumi_id) || null,
    record_state: owned.has(row.bangumi_id) ? 'linked' : 'no_confirmed_record', can_add_from_series: !owned.has(row.bangumi_id) }))
  data.content_scope_context = scope === 'safe' ? safeScope : adultScope
  return data
}
const client = createRecommendationClient(transport)
api.defaults.adapter = async config => ({ ...(await transport.get(config.url, config)), config, status: 200, statusText: 'OK', headers: {} })
window.addEventListener('keydown', event => {
  if (event.altKey && event.shiftKey && event.code === 'KeyU') { revision++; failNext = true }
  if (event.altKey && event.shiftKey && event.code === 'KeyO') { closed = !closed; window.dispatchEvent(new Event('recommendation-data-changed')) }
  if (event.altKey && event.shiftKey && event.code === 'KeyC') followRevision++
  if (event.altKey && event.shiftKey && event.code === 'KeyN') {activityRows.push(...Array.from({length:25},(_,i)=>activityRow(i+1)));activityGeneration++}
})
const previewItem = { id: 9, title: '风与星的旅程', japaneseTitle: 'Synthetic Story', tags: ['日常', '音乐'], tagColors: {}, score: 8,
  period: '2026-1', studio: '私人填写的公司名', episodes: '12', status: 'completed', description: '本页仅有合成资料。', review: '', baikeUrl: '', cover: '', posterUrl: '' }
function Origin() {
  const [open, setOpen] = useState(false), [preview, setPreview] = useState(false), [filter, setFilter] = useState('看过')
  return <main className="memphis-rec-container" style={{ padding: 24, minHeight: 1800 }}><div className="rec-page"><h1>合成原页 / 番剧探索</h1>
    <p>返回时保留筛选、详情与滚动。仅本机合成资料。</p><select aria-label="原页筛选" value={filter} onChange={e => setFilter(e.target.value)}><option>看过</option><option>想看</option></select>
    <CreditsEntry capabilities={creditsCapability} /><button className="rec-button" onClick={() => setOpen(true)}>打开推荐详情</button>
    <button className="rec-button" onClick={() => setPreview(true)}>打开私人预览</button>
    {open && <RecommendationDialog title="风与星的旅程" onClose={() => setOpen(false)}><p>合成推荐详情</p><CreditsSummary client={client} bangumiId={1} /></RecommendationDialog>}
    {preview && <DetailModal selectedItem={previewItem} isPrivateJournal closeModal={() => setPreview(false)} />}
    <p style={{ marginTop: 900 }}><button className="rec-button" onClick={() => setOpen(true)}>从页面下方打开详情</button></p>
  </div></main>
}
function CallCounts() {
  const [, tick] = useState(0)
  useEffect(() => { const timer = setInterval(() => tick(n => n + 1), 300); return () => clearInterval(timer) }, [])
  return <output aria-label="合成接口读取计数" style={{ display: 'block', fontSize: 12 }}>作品列表 {calls.filter(p => /credits\/entities\/.*\/works/.test(p)).length} · 系列摘要 {calls.filter(p => /series\/\d+\/workspace\/$/.test(p)).length} · 关系批次 {calls.filter(p => p.endsWith('series/annotations/')).length}</output>
}
const app = <StrictMode><CallCounts /><BrowserRouter><SeriesNavigation renderCredits={overlay => <CreditsExplorer client={client} overlay={overlay} />}
  renderSeries={overlay => <SeriesRelations client={client} overlay={overlay} />}>
  <Route path="/dashboard" element={<Origin />} /><Route path="/recommendations" element={<Origin />} />
  <Route path="/recommendations/similar" element={<Origin />} /><Route path="/recommendations/tags" element={<Origin />} />
  <Route path="*" element={<main style={{ padding: 24 }}><h1>13E 本机隔离验收</h1><Link to="/recommendations">从推荐页开始</Link><br /><Link to="/recommendations/credits">直接打开人物与制作</Link></main>} />
</SeriesNavigation></BrowserRouter></StrictMode>
const viewport = new URLSearchParams(location.search).get('viewport')
createRoot(document.getElementById('root')).render(viewport ? <iframe title={`${viewport}px 隔离视口`} src="/tests/fixtures/creditsHarness.html"
  style={{ border: 0, width: `${Number(viewport)}px`, height: viewport === '390' ? 844 : 1000,
    transformOrigin: 'top left', transform: `scale(${Math.min(1, innerWidth / Number(viewport))})` }} /> : app)
