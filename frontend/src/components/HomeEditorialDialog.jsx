import { useEffect, useRef, useState } from 'react'
import api from '../api/api.js'
import CurationDialog from './CurationDialog.jsx'
import './Curations.css'
import './HomeEditorialDialog.css'

const clone = value => structuredClone(value)
const message = error => typeof error.response?.data?.detail === 'string' ? error.response.data.detail
  : Array.isArray(error.response?.data) ? error.response.data.join('；') : '暂时无法完成，请保留编辑后重试。'

export default function HomeEditorialDialog({ onClose }) {
  const [payload, setPayload] = useState(null)
  const [draft, setDraft] = useState(null)
  const [knownRecords, setKnownRecords] = useState({})
  const [tab, setTab] = useState('selection')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [candidateAttempt, setCandidateAttempt] = useState(0)
  const [candidates, setCandidates] = useState(null)
  const [candidateError, setCandidateError] = useState('')
  const [candidateBusy, setCandidateBusy] = useState(false)
  const [previewRevision, setPreviewRevision] = useState(null)
  const [phone, setPhone] = useState(false)
  const previewFrame = useRef(null)
  const content = useRef(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const dirty = Boolean(payload && JSON.stringify(draft) !== JSON.stringify(payload.draft))
  const active = tab === 'records' ? 'records' : 'selection'
  const section = draft?.[active]
  const manual = Boolean(section?.mode === 'manual' && tab !== 'preview')
  const mergeRecords = records => setKnownRecords(previous => ({ ...previous, ...Object.fromEntries(records.map(row => [row.id, row])) }))
  const accept = data => { setPayload(data); setDraft(clone(data.draft)); mergeRecords(data.records); setConflict(false); setPreviewRevision(null) }

  useEffect(() => {
    content.current?.closest('.curation-dialog-body')?.scrollTo({ top: 0, behavior: 'instant' })
  }, [tab])

  useEffect(() => {
    if (!dirty) return undefined
    const preventLoss = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', preventLoss)
    return () => window.removeEventListener('beforeunload', preventLoss)
  }, [dirty])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api.get('home/editorial/', { signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) accept(response.data)
    }).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [loadAttempt])

  useEffect(() => {
    const receive = event => {
      if (event.origin !== window.location.origin || event.source !== previewFrame.current?.contentWindow
        || event.data?.type !== 'home-editorial-preview-ready' || event.data.revision !== payload?.revision) return
      setPreviewRevision(event.data.success ? payload.revision : null)
      setError(event.data.success ? '' : '草稿预览尚有内容未能读取，请重新预览后再发布。')
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [payload?.revision])

  useEffect(() => {
    if (!manual) return undefined
    const controller = new AbortController()
    setCandidateError(''); setCandidateBusy(true)
    api.get('home/editorial/candidates/', { params: { search: query, page }, signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) { setCandidates(response.data); mergeRecords(response.data.results) }
    }).catch(error => { if (!controller.signal.aborted) setCandidateError(message(error)) })
      .finally(() => { if (!controller.signal.aborted) setCandidateBusy(false) })
    return () => controller.abort()
  }, [manual, query, page, candidateAttempt])

  const update = change => {
    setDraft(previous => ({ ...previous, [active]: { ...previous[active], ...change } }))
    setNotice(''); setPreviewRevision(null)
  }
  const updateItem = (index, change) => update({ items: section.items.map((item, position) => position === index ? { ...item, ...change } : item) })
  const move = (index, offset) => {
    const items = [...section.items]
    ;[items[index], items[index + offset]] = [items[index + offset], items[index]]
    update({ items })
  }
  const save = async () => {
    setBusy(true); setError(''); setNotice('')
    try { const response = await api.patch('home/editorial/', { revision: payload.revision, draft }); accept(response.data); setNotice('草稿已保存，公开首页尚未改变。') }
    catch (error) { setError(message(error)); setConflict(error.response?.status === 409) }
    finally { setBusy(false) }
  }
  const publish = async () => {
    setBusy(true); setError(''); setNotice('')
    try { const response = await api.post('home/editorial/', { action: 'publish', revision: payload.revision }); accept(response.data); setTab('selection'); setNotice('首页内容已发布。') }
    catch (error) { setError(message(error)); setConflict(error.response?.status === 409); setPreviewRevision(null) }
    finally { setBusy(false) }
  }
  const reload = () => { setConfirmDiscard(''); setLoadAttempt(value => value + 1) }
  const close = () => dirty ? setConfirmDiscard('close') : onClose()
  const other = draft?.[active === 'selection' ? 'records' : 'selection']
  const otherIds = new Set(other?.mode === 'manual' ? other.items.map(item => item.record_id) : [])
  const limit = active === 'selection' && section?.kind === 'record' ? 1 : 3
  const invalid = new Set(payload?.invalid_record_ids || [])

  return <CurationDialog title="首页内容编排" sticker="HOME EDITORIAL" onClose={close} busy={busy} drawer closeOnBackdrop={false}
    closeLabel="关闭首页编排" className="home-editorial-dialog" footer={<div className="home-editorial-footer">
      <span>{dirty ? '本页有未保存编辑' : payload?.has_unpublished_changes ? '草稿尚未发布' : '公开首页与草稿一致'}</span>
      <button type="button" disabled={!payload || busy || conflict} onClick={save}>保存草稿</button>
      <button type="button" disabled={!payload || dirty || busy || conflict} onClick={() => { setTab('preview'); setNotice('') }}>预览首页</button>
      <button type="button" className="home-editorial-publish" disabled={!payload?.revision || dirty || busy || conflict || previewRevision !== payload.revision} onClick={publish}>{busy ? '正在处理…' : '发布首页'}</button>
      <button type="button" disabled={busy} onClick={close}>取消</button>
    </div>}>
    <div ref={content}>
    <div className="home-editorial-status" role="status">{payload?.published_at ? `上次发布：${new Date(payload.published_at).toLocaleString()}` : '当前使用默认自动编排'} · 保存草稿后，预览桌面和手机效果，再发布。</div>
    {error && <div className="home-editorial-error" role="alert">{error}<button type="button" disabled={busy} onClick={() => dirty ? setConfirmDiscard('reload') : reload()}>重新读取</button></div>}
    {notice && <p className="home-editorial-notice" role="status">{notice}</p>}
    {confirmDiscard && <div className="home-editorial-confirm" role="alert"><p>本页尚有未保存编辑，是否放弃这些编辑？已保存的草稿仍会保留。</p><div><button type="button" onClick={() => { if (confirmDiscard === 'close') onClose(); else reload() }}>放弃本页编辑</button><button type="button" onClick={() => setConfirmDiscard('')}>继续编辑</button></div></div>}
    {!payload && !error && <p role="status">正在读取首页编排…</p>}
    {payload && draft && <>
      <nav className="home-editorial-tabs" aria-label="首页编排区块">{[['selection', '站长选页'], ['records', '从站长的手账里挑几页'], ['preview', '草稿预览']].map(([key, label]) => <button type="button" aria-pressed={tab === key} key={key} disabled={busy || key === 'preview' && dirty} onClick={() => setTab(key)}>{label}</button>)}</nav>
      {tab === 'preview' ? <section className="home-editorial-preview" aria-label="首页草稿预览">
        <div><strong>仅本人可见 · 尚未发布</strong><label>预览尺寸<select value={phone ? 'phone' : 'desktop'} onChange={event => setPhone(event.target.value === 'phone')}><option value="desktop">桌面</option><option value="phone">手机</option></select></label><button type="button" onClick={() => { setPreviewRevision(null); setPreviewAttempt(value => value + 1) }}>重新预览</button></div>
        <iframe ref={previewFrame} key={`${payload.revision}-${previewAttempt}`} src={`/?home_preview=1&revision=${payload.revision}`} title="首页草稿预览" className={phone ? 'is-phone' : ''} />
      </section> : <fieldset className="home-editorial-fields" disabled={busy}>
        <label>展示方式<select value={section.mode} onChange={event => update({ mode: event.target.value })}><option value="auto">自动选择</option><option value="manual">手动编排</option></select></label>
        {section.mode === 'auto' ? <p className="home-editorial-explanation">{active === 'selection' ? '按公开主题、个人评分和更新时间选择，主题不足时展示单部作品。' : '从最近更新的公开记录中挑选，并避开站长选页中已经出现的作品。'} 已有手动选择会保留，切回手动后可继续编辑。</p> : <>
          {active === 'selection' && <div className="home-editorial-selection-fields"><label>选页类型<select value={section.kind} onChange={event => update({ kind: event.target.value })}><option value="theme">主题选页（1—3 部）</option><option value="record">单部精选（1 部）</option></select></label><label>{section.kind === 'theme' ? '主题标题' : '选页标题（可留空使用番名）'}<input value={section.title} maxLength={60} onChange={event => update({ title: event.target.value })} /></label><label className="home-editorial-wide">导语／推荐理由<textarea value={section.intro} maxLength={300} rows={3} onChange={event => update({ intro: event.target.value })} /></label></div>}
          <h3>已选 {section.items.length} / {limit} 部 · 按下列顺序展示</h3>
          <div className="home-editorial-selected">{section.items.map((item, index) => {
            const record = knownRecords[item.record_id]
            return <article key={item.record_id}><div className="home-editorial-selected-heading"><strong>{record?.title || `记录 #${item.record_id}`}</strong>{invalid.has(item.record_id) && <span className="home-editorial-invalid">已不可公开，请替换</span>}<div><button type="button" disabled={index === 0} aria-label={`上移第 ${index + 1} 部`} onClick={() => move(index, -1)}>↑</button><button type="button" disabled={index === section.items.length - 1} aria-label={`下移第 ${index + 1} 部`} onClick={() => move(index, 1)}>↓</button><button type="button" onClick={() => update({ items: section.items.filter((_, position) => position !== index) })}>移除</button></div></div>
              <div className="home-editorial-item-body"><div className="home-editorial-poster" aria-hidden="true">{record?.cover && <img src={record.cover} alt="" style={{ objectPosition: item.position }} />}</div><div><label>海报取景<select value={item.position} onChange={event => updateItem(index, { position: event.target.value })}><option value="center">居中</option><option value="top">靠上</option><option value="bottom">靠下</option></select></label>{active === 'records' && <label>首页短推荐（留空使用公开感想摘要）<textarea maxLength={300} rows={2} value={item.note} onChange={event => updateItem(index, { note: event.target.value })} /></label>}</div></div>
            </article>
          })}</div>
          <form className="home-editorial-search" onSubmit={event => { event.preventDefault(); setPage(1); setQuery(search.trim()); setCandidateAttempt(value => value + 1) }}><label>从站长已公开的作品中选择<input value={search} maxLength={120} placeholder="搜索中文名或日文名" onChange={event => setSearch(event.target.value)} /></label><button type="submit" disabled={candidateBusy}>搜索作品</button></form>
          {candidateBusy && <p role="status">正在读取可选作品…</p>}
          {candidateError && <div className="home-editorial-error" role="alert">{candidateError}<button type="button" onClick={() => setCandidateAttempt(value => value + 1)}>重试选片</button></div>}
          {!candidateBusy && !candidateError && <div className="home-editorial-candidates">{candidates?.results.map(record => {
            const selected = section.items.some(item => item.record_id === record.id)
            const used = otherIds.has(record.id)
            return <div key={record.id}><span>{record.title}<small>{record.original}</small></span><button type="button" disabled={selected || used || section.items.length >= limit} onClick={() => update({ items: [...section.items, { record_id: record.id, position: 'center', note: '' }] })}>{selected ? '已选择' : used ? '另一处已使用' : '选择'}</button></div>
          })}{candidates?.results.length === 0 && <p>没有匹配的公开作品。</p>}</div>}
          <div className="home-editorial-pagination"><button type="button" disabled={candidateBusy || !candidates?.has_previous} onClick={() => setPage(value => value - 1)}>上一页</button><span>第 {page} 页</span><button type="button" disabled={candidateBusy || !candidates?.has_next} onClick={() => setPage(value => value + 1)}>下一页</button></div>
        </>}
      </fieldset>}
    </>}
    </div>
  </CurationDialog>
}
