import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import api from '../api/api.js'
import BackToTop from '../components/BackToTop.jsx'
import { discoveryPosition, rememberDiscovery, validateDiscovery } from '../utils/discovery.js'
import '../styles/discovery.css'

gsap.registerPlugin(useGSAP)

export function DiscoveryPoster({ item, detail = false }) {
  const [failed, setFailed] = useState('')
  const [loaded, setLoaded] = useState('')
  return <span className={`discovery-poster${detail ? ' is-detail' : ''}`}>
    {item.cover && failed !== item.cover ? <>{loaded !== item.cover && <i className="fa-solid fa-book-open discovery-image-placeholder" aria-hidden="true" />}<img src={item.cover} alt={`${item.title} 海报`} loading={detail ? 'eager' : 'lazy'} decoding="async" onLoad={() => setLoaded(item.cover)} onError={() => setFailed(item.cover)} /></>
      : <span className="discovery-poster-fallback"><i className="fa-solid fa-book-open" aria-hidden="true" /><span>{item.title}</span><small>海报待补充</small></span>}
  </span>
}

export function DiscoveryFailure({ error, retry, reset }) {
  const detail = Array.isArray(error?.response?.data) ? error.response.data.join('；') : error?.response?.data?.detail
  return <div className="discovery-state" role="status"><strong>{typeof detail === 'string' ? detail : '这一页暂时没有翻开，请稍后重试。'}</strong><div>
    <button type="button" onClick={retry}>重新读取</button>{reset && <button type="button" onClick={reset}>重置目录条件</button>}
  </div></div>
}

export default function Discover() {
  const root = useRef(null), restoring = useRef(false)
  const location = useLocation(), [params, setParams] = useSearchParams()
  const [text, setText] = useState(params.get('q') || '')
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0), [resource, setState] = useState({ status: 'loading', query: location.search })
  const state = resource.query === location.search ? resource : { status: 'loading', data: null, error: null }
  const [options, setOptions] = useState({ tags: [], types: ['TV', 'OVA', '剧场版', 'WEB', '短片', '动态漫画'] })
  const saved = discoveryPosition(location.key)
  useEffect(() => setText(params.get('q') || ''), [location.search])
  useEffect(() => {
    if (text.trim() === (params.get('q') || '')) return undefined
    const timer = setTimeout(() => update({ q: text.trim() }, true), 450)
    return () => clearTimeout(timer)
  }, [text, location.search])
  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading', query: location.search, data: null, error: null })
    api.get(`discovery/${location.search}`, { signal: controller.signal, optionalAuth: true, connectionRetry: false }).then(response => {
      if (!controller.signal.aborted) { const data = validateDiscovery(response.data); setState({ status: 'ready', query: location.search, data, error: null }); setOptions(data.filters) }
    }).catch(error => { if (!controller.signal.aborted) setState({ status: 'error', query: location.search, data: null, error }) })
    return () => controller.abort()
  }, [location.search, attempt])

  useLayoutEffect(() => {
    restoring.current = Boolean(discoveryPosition(location.key))
    if (!restoring.current) window.scrollTo({ top: 0, behavior: 'instant' })
    let frame
    const save = () => { if (!restoring.current) rememberDiscovery(location.key, { y: window.scrollY }) }
    const listener = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(save) }
    window.addEventListener('scroll', listener, { passive: true })
    const cancel = () => { restoring.current = false }
    window.addEventListener('wheel', cancel, { passive: true }); window.addEventListener('touchstart', cancel, { passive: true })
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', listener); window.removeEventListener('wheel', cancel); window.removeEventListener('touchstart', cancel) }
  }, [location.key])
  useLayoutEffect(() => {
    if (state.status === 'loading') return undefined
    const frame = requestAnimationFrame(() => {
      const previous = discoveryPosition(location.key)
      if (restoring.current && previous) {
        window.scrollTo({ top: previous.y, behavior: 'instant' })
        if (previous.item) root.current.querySelector(`[data-work-id="${previous.item}"] a`)?.focus({ preventScroll: true })
      }
      restoring.current = false
    })
    return () => cancelAnimationFrame(frame)
  }, [state.status, location.key])
  useGSAP(() => {
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      if (!saved) gsap.from('.discovery-opening-title, .discovery-note', { y: 14, opacity: 0, duration: .36, stagger: .06, clearProps: 'transform,opacity', ease: 'power3.out' })
    })
    return () => media.revert()
  }, { scope: root })
  useGSAP(() => {
    if (state.status !== 'ready' || saved || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    gsap.from('.discovery-card', { y: 10, opacity: .3, duration: .26, stagger: .015, clearProps: 'transform,opacity', ease: 'power2.out' })
  }, { scope: root, dependencies: [state.status, location.search], revertOnUpdate: true })

  const update = (values, replace = false) => {
    const next = new URLSearchParams(params)
    next.delete('cursor')
    Object.entries(values).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key))
    setParams(next, { replace })
  }
  const page = token => { const next = new URLSearchParams(params); token ? next.set('cursor', token) : next.delete('cursor'); setParams(next) }
  const filters = ['tag', 'year', 'quarter', 'type'].filter(key => params.get(key))
  const remember = event => {
    const work = event.target.closest('[data-work-id]')
    if (work && event.target.closest('a')) {
      const rect = work.querySelector('.discovery-poster').getBoundingClientRect()
      rememberDiscovery(location.key, { y: window.scrollY, item: Number(work.dataset.workId),
        coverRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, viewport: window.innerWidth } })
    }
  }
  return <main className="discovery-page" ref={root} onClickCapture={remember}>
    <section className="discovery-opening" aria-labelledby="discovery-title">
      <div className="discovery-edition"><span>DISCOVERY / 动画索引簿</span><span>从这里，翻到下一部 ↘</span></div>
      <div className="discovery-opening-row"><div className="discovery-opening-title"><span>好故事，</span><h1 id="discovery-title">总有下一页<b>。</b></h1></div><aside className="discovery-note"><span className="discovery-tape" aria-hidden="true" /><i className="fa-solid fa-bookmark" aria-hidden="true" /><h2>先遇见，再记下来。</h2><p>从名字、题材或某个年份出发。<br />找到喜欢的，再放进自己的手账。</p><small>BROWSE → KEEP</small></aside><span className="discovery-star" aria-hidden="true">✳</span></div>
      <form className="discovery-search" role="search" onSubmit={event => { event.preventDefault(); update({ q: text.trim() }) }}>
        <i className="fa-solid fa-magnifying-glass" aria-hidden="true" /><label className="discovery-sr" htmlFor="discovery-query">查找动画</label><input id="discovery-query" type="search" value={text} maxLength={120} onChange={event => setText(event.target.value)} placeholder="番名、日文名或 Bangumi ID" /><button type="submit">查找动画 ↗</button>
      </form><div className="discovery-search-foot"><span>公开动画目录 · 以当前收录资料为准</span><Link to={`/showcase?${new URLSearchParams({ search: text.trim(), page_size: '24' })}`}>只想翻站长的手账？ ↗</Link></div>
    </section>
    <section aria-labelledby="discovery-catalog-title" className="discovery-catalog">
      <div className="discovery-section-heading"><h2 id="discovery-catalog-title"><span>01</span> 翻翻动画目录</h2><small>FIND YOUR NEXT STORY</small></div>
      <div className="discovery-filter-top"><div className="discovery-tabs" aria-label="快捷题材">{['', '日常', '奇幻', '音乐'].map(tag => <button type="button" key={tag} aria-pressed={(params.get('tag') || '') === tag} onClick={() => update({ tag })}>{tag || '全部'}</button>)}</div><button type="button" className="discovery-filter-toggle" aria-expanded={expanded} aria-controls="discovery-filters" onClick={() => setExpanded(value => !value)}><i className="fa-solid fa-sliders" aria-hidden="true" /> 筛选{filters.length > 0 ? ` ${filters.length}` : ''}</button></div>
      <div id="discovery-filters" className="discovery-filters" hidden={!expanded}>
        <label>全部题材<select value={params.get('tag') || ''} onChange={event => update({ tag: event.target.value })}><option value="">不限题材</option>{options.tags.map(tag => <option key={tag}>{tag}</option>)}</select></label>
        <label>放送年份<input type="number" inputMode="numeric" min="1000" max="9999" placeholder="例如 2026" key={params.get('year') || 'any'} defaultValue={params.get('year') || ''} onBlur={event => { if (event.target.value !== (params.get('year') || '')) update({ year: event.target.value }) }} onKeyDown={event => { if (event.key === 'Enter') event.target.blur() }} /></label>
        <label>放送季度<select value={params.get('quarter') || ''} onChange={event => update({ quarter: event.target.value })}><option value="">不限季度</option>{['冬季 / 1—3 月', '春季 / 4—6 月', '夏季 / 7—9 月', '秋季 / 10—12 月'].map((label, i) => <option key={label} value={i+1}>{label}</option>)}</select></label>
        <label>作品类型<select value={params.get('type') || ''} onChange={event => update({ type: event.target.value })}><option value="">全部类型</option>{options.types.map(type => <option key={type}>{type}</option>)}</select></label>
      </div>
      <div className="discovery-result-bar"><span role="status" aria-live="polite">{state.status === 'loading' ? '正在翻开目录…' : state.status === 'ready' ? `本页 ${state.data.results.length} 部${state.data.next ? ' · 还有下一页' : ''}` : '目录未能读取'}</span><div>{(filters.length > 0 || params.get('q')) && <button type="button" onClick={() => setParams({})}>清除筛选</button>}<label className="discovery-sort">排序<select aria-label="目录排序" value={params.get('sort') || 'newest'} onChange={event => update({ sort: event.target.value })}><option value="newest">放送时间：新到旧</option><option value="oldest">放送时间：旧到新</option><option value="score">Bangumi 评分</option></select></label></div></div>
      {state.status === 'error' && <DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} reset={() => { if (state.error?.response?.data?.code === 'discovery_cursor_invalid') { const next = new URLSearchParams(params); next.delete('cursor'); setParams(next) } else setParams({}) }} />}
      {state.status === 'loading' && <div className="discovery-skeletons" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <span key={i} />)}</div>}
      {state.status === 'ready' && <>{state.data.results.length ? <div className="discovery-grid">{state.data.results.map((item, index) => <article className="discovery-card" key={item.bangumi_id} data-work-id={item.bangumi_id}>
        <span className="discovery-file-label" aria-hidden="true">FILE / {String(index+1).padStart(2, '0')}</span>
        <Link to={item.href} className="discovery-cover-link" state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key } }}><DiscoveryPoster item={item} /><span className="discovery-cover-arrow" aria-hidden="true">↗</span><span className="discovery-sr">查看{item.title}的详情</span></Link>
        <div className="discovery-card-meta"><span>{item.season || '放送时间待补'} · {item.type || '类型待补'}</span><span>Bangumi {item.score ? item.score.toFixed(1) : '暂无评分'}</span></div>
        <h3><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key } }}>{item.title}</Link></h3><p className="discovery-card-tags">{item.tags.slice(0, 3).join(' / ') || '题材待补充'}</p>
        <div className="discovery-card-bottom"><span>公开作品资料</span><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key } }}>翻开这一页 ↗</Link></div>
      </article>)}</div> : <div className="discovery-state"><h3>这一页还没有匹配的故事。</h3><p>可以减少筛选条件，或换一个中文名、日文名再找找。</p><button type="button" onClick={() => setParams({})}>查看目录首页</button></div>}
      <div className="discovery-pagination"><span>一页一页翻，不急着找到答案。</span><div><button type="button" disabled={!state.data.previous} onClick={() => page(state.data.previous)}>上一页</button><button type="button" disabled={!state.data.next} onClick={() => page(state.data.next)}>下一页 →</button></div></div></>}
    </section>
    <aside className="discovery-journal-strip"><span aria-hidden="true">✳</span><div><small>YOUR PRIVATE PAGES</small><h2>找到的喜欢，也有地方安放。</h2><p>记录、观看安排和片单，接着在你的手账里完成。</p></div><Link to="/dashboard">打开我的手账 ↗</Link></aside>
    <BackToTop theme="memphis" />
  </main>
}
