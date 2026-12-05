import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import api from '../api/api.js'
import BackToTop from '../components/BackToTop.jsx'
import DiscoveryJournalProvider, { DiscoveryJournalAction } from '../components/DiscoveryJournal.jsx'
import { DISCOVERY_QUICK_TAGS, discoveryPosition, rememberDiscovery, validateDiscovery } from '../utils/discovery.js'
import '../styles/discovery.css'
import '../styles/discovery-b2.css'
import '../styles/discovery-b3.css'

gsap.registerPlugin(useGSAP)

export function DiscoveryPoster({ item, detail = false }) {
  const [failed, setFailed] = useState('')
  const [loaded, setLoaded] = useState('')
  return <span className={`discovery-poster${detail ? ' is-detail' : ''}`}>
    {item.cover && failed !== item.cover ? <>{loaded !== item.cover && <i className="fa-solid fa-book-open discovery-image-placeholder" aria-hidden="true" />}<img className={loaded === item.cover ? 'is-loaded' : ''} src={item.cover} alt={`${item.title} 海报`} loading={detail ? 'eager' : 'lazy'} decoding="async" onLoad={() => setLoaded(item.cover)} onError={() => setFailed(item.cover)} /></>
      : <span className="discovery-poster-fallback"><i className="fa-solid fa-book-open" aria-hidden="true" /><span>{item.title}</span><small>海报待补充</small></span>}
  </span>
}

export function DiscoveryFailure({ error, retry, reset }) {
  const detail = Array.isArray(error?.response?.data) ? error.response.data.join('；') : error?.response?.data?.detail
  return <div className="discovery-state" role="status"><strong>{typeof detail === 'string' ? detail : '这一页暂时没有翻开，请稍后重试。'}</strong><div>
    <button type="button" onClick={retry}>重新读取</button>{reset && <button type="button" onClick={reset}>重置目录条件</button>}
  </div></div>
}

export function DiscoveryRating({ item }) {
  return <span className="discovery-rating"><span>Bangumi {item.score ? item.score.toFixed(1) : '暂无评分'}</span><small>{item.rating_count == null ? '评分人数待补' : `${item.rating_count.toLocaleString()} 人评分`}{item.rating_count != null && item.rating_count < 100 && item.score ? ' · 样本较少' : ''}</small></span>
}

export default function Discover() {
  const root = useRef(null), restoring = useRef(false)
  const pending = useRef(null), keyboard = useRef(false), resultTarget = useRef(null)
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
    // Routes also renders saved background locations for series overlays and
    // reports POP inside that context. Use explicit query intent + saved keys.
    restoring.current = !pending.current && Boolean(discoveryPosition(location.key))
    if (!restoring.current && !pending.current) window.scrollTo({ top: 0, behavior: 'instant' })
    let frame
    const save = () => { if (!restoring.current) rememberDiscovery(location.key, { ...discoveryPosition(location.key), y: window.scrollY }) }
    const listener = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(save) }
    window.addEventListener('scroll', listener, { passive: true })
    const cancel = () => { restoring.current = false; pending.current = null }
    const cancelKey = event => { if (['PageDown','PageUp','Home','End','ArrowDown','ArrowUp'].includes(event.key) && event.target === document.body) cancel() }
    window.addEventListener('keydown', cancelKey)
    window.addEventListener('wheel', cancel, { passive: true }); window.addEventListener('touchstart', cancel, { passive: true })
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', listener); window.removeEventListener('wheel', cancel); window.removeEventListener('touchstart', cancel); window.removeEventListener('keydown', cancelKey) }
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
      if (pending.current?.search === location.search) {
        const intent = pending.current; pending.current = null
        if (intent.reveal) revealResults(intent.focus)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [state.status, location.key, attempt])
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

  const revealResults = focus => {
    const node = resultTarget.current
    if (!node) return
    const offset = (document.querySelector('.public-site-nav')?.getBoundingClientRect().height || 0) + 16
    window.scrollTo({ top: Math.max(0, window.scrollY + node.getBoundingClientRect().top - offset), behavior: 'instant' })
    if (focus) node.focus({ preventScroll: true })
  }
  const navigateResults = (next, replace = false, reveal = true) => {
    const query = next.toString(), search = query ? `?${query}` : ''
    pending.current = { search, focus: keyboard.current, reveal }
    if (search === location.search) {
      if (reveal && state.status !== 'loading') { pending.current = null; revealResults(keyboard.current) }
      return
    }
    setParams(next, { replace })
  }
  const update = (values, replace = false) => {
    const next = new URLSearchParams(params)
    next.delete('cursor')
    Object.entries(values).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key))
    navigateResults(next, replace, !replace)
  }
  const page = token => { const next = new URLSearchParams(params); token ? next.set('cursor', token) : next.delete('cursor'); navigateResults(next) }
  const filters = ['tag', 'year', 'quarter', 'type', 'region', 'release', 'min_votes'].filter(key => params.get(key))
  const policy = state.data?.policy
  const scope = params.get('scope') || (params.get('q') ? 'all' : 'curated')
  const release = params.get('release') || (scope === 'all' ? 'all' : 'released')
  const broaden = () => update({ scope: 'all', region: '', min_votes: '0', release: 'all', sort: 'newest' })
  const remember = event => {
    const work = event.target.closest('[data-work-id]')
    if (work && event.target.closest('a')) {
      rememberDiscovery(location.key, { y: window.scrollY, item: Number(work.dataset.workId) })
    }
  }
  return <main className="discovery-page" ref={root} onClickCapture={remember} onPointerDownCapture={() => { keyboard.current = false }} onKeyDownCapture={() => { keyboard.current = true }}>
    <nav className="public-explore-nav" aria-label="动画探索入口"><Link to="/discover" aria-current="page">动画目录</Link><Link to="/season">本季与放送</Link><Link to="/rankings">榜单与数据</Link></nav>
    <section className="discovery-opening" aria-labelledby="discovery-title">
      <div className="discovery-edition"><span>DISCOVERY / 动画索引簿</span><span>从这里，翻到下一部 ↘</span></div>
      <div className="discovery-opening-row"><div className="discovery-opening-title"><span>好故事，</span><h1 id="discovery-title">总有下一页<b>。</b></h1></div><aside className="discovery-note"><span className="discovery-tape" aria-hidden="true" /><i className="fa-solid fa-bookmark" aria-hidden="true" /><h2>先遇见，再记下来。</h2><p>从名字、题材或某个年份出发。<br />找到喜欢的，再放进自己的手账。</p><small>BROWSE → KEEP</small></aside><span className="discovery-star" aria-hidden="true">✳</span></div>
      <form className="discovery-search" role="search" onSubmit={event => { event.preventDefault(); update({ q: text.trim() }) }}>
        <i className="fa-solid fa-magnifying-glass" aria-hidden="true" /><label className="discovery-sr" htmlFor="discovery-query">查找动画</label><input id="discovery-query" type="search" value={text} maxLength={120} onChange={event => setText(event.target.value)} placeholder="番名、日文名或 Bangumi ID" /><button type="submit">查找动画 ↗</button>
      </form><div className="discovery-search-foot"><span>公开动画目录 · 以当前收录资料为准</span><Link to={`/showcase?${new URLSearchParams({ search: text.trim(), page_size: '24' })}`}>只想翻站长的手账？ ↗</Link></div>
    </section>
    <section aria-labelledby="discovery-catalog-title" className="discovery-catalog">
      <div className="discovery-section-heading"><h2 id="discovery-catalog-title"><span>01</span> 翻翻动画目录</h2><small>FIND YOUR NEXT STORY</small></div>
      <div className="discovery-scope" aria-label="目录范围">{[['curated', '番剧精选'], ['all', '全部已收录']].map(([value, label]) => <button type="button" key={value} aria-pressed={scope === value} onClick={() => update({ scope: value, region: '', min_votes: '', release: '', sort: value === 'all' ? 'newest' : 'merit' })}>{label}</button>)}<span>精选聚焦正式动画；按名字搜索时默认扩大范围。</span></div>
      <div className="discovery-filter-top"><div className="discovery-tabs" aria-label="快捷题材">{DISCOVERY_QUICK_TAGS.map(tag => <button type="button" key={tag} aria-pressed={(params.get('tag') || '') === tag} onClick={() => update({ tag })}>{tag || '全部'}</button>)}</div><button type="button" className="discovery-filter-toggle" aria-expanded={expanded} aria-controls="discovery-filters" onClick={() => setExpanded(value => !value)}><i className="fa-solid fa-sliders" aria-hidden="true" /> 更多筛选{filters.length > 0 ? ` ${filters.length}` : ''}</button></div>
      <div id="discovery-filters" className="discovery-filters" hidden={!expanded}>
        <label>全部题材<select aria-label="全部题材" value={params.get('tag') || ''} onChange={event => update({ tag: event.target.value })}><option value="">不限题材</option>{options.tags.map(tag => <option key={tag}>{tag}</option>)}</select></label>
        <label>放送年份<input type="number" inputMode="numeric" min="1000" max="9999" placeholder="例如 2026" key={params.get('year') || 'any'} defaultValue={params.get('year') || ''} onBlur={event => { if (event.target.value !== (params.get('year') || '')) update({ year: event.target.value }) }} onKeyDown={event => { if (event.key === 'Enter') event.target.blur() }} /></label>
        <label>放送季度<select aria-label="放送季度" value={params.get('quarter') || ''} onChange={event => update({ quarter: event.target.value })}><option value="">不限季度</option>{['冬季 / 1—3 月', '春季 / 4—6 月', '夏季 / 7—9 月', '秋季 / 10—12 月'].map((label, i) => <option key={label} value={i+1}>{label}</option>)}</select></label>
        <label>作品类型<select aria-label="作品类型" value={params.get('type') || ''} onChange={event => update({ type: event.target.value })}><option value="">全部类型</option>{options.types.map(type => <option key={type}>{type}</option>)}</select></label>
        <label>作品地区<select aria-label="作品地区" value={params.get('region') || (scope === 'curated' ? '日本' : 'any')} onChange={event => update({ region: event.target.value || 'any' })}><option value="any">不限地区</option>{(options.regions || ['日本', '中国大陆', '美国', '法国', '英国', '韩国']).map(region => <option key={region}>{region}</option>)}<option value="unknown">地区待补充</option></select></label>
        <label>放送状态<select aria-label="放送状态" value={release} onChange={event => update({ release: event.target.value, ...(event.target.value === 'upcoming' ? { sort: 'newest', min_votes: '0' } : {}) })}><option value="released">已放送</option><option value="upcoming">待播</option><option value="all">不限状态</option></select></label>
        <label>评分人数<select aria-label="评分人数" value={params.get('min_votes') || (scope === 'curated' && release !== 'upcoming' && !params.get('q') ? '100' : '0')} onChange={event => update({ min_votes: event.target.value })}><option value="0">不限人数</option>{[100, 200, 500].map(count => <option key={count} value={count}>至少 {count} 人</option>)}</select></label>
      </div>
      {policy && <div className="discovery-policy"><span>{policy.scope === 'curated' ? '番剧精选' : '全部已收录'}</span>{policy.region && policy.region !== 'any' && <span>{policy.region === 'unknown' ? '地区待补充' : policy.region}</span>}<span>{policy.ranking_released_only ? '已放送 · 评分榜范围' : ({ released: '已放送', upcoming: '待播', all: '不限放送状态' })[policy.release]}</span>{Number(policy.min_votes) > 0 && <span>≥ {policy.min_votes} 人评分{policy.recent_grace ? ' · 近 30 天新番宽限' : ''}</span>}<details><summary>浏览规则</summary><p>精选采用来源明确标注的地区与正式作品类型，排除已明确分类的广告、MV、宣传片和总集篇。口碑优先综合评分与人数，使用固定 100 人、7 分的平滑基准；卡片始终展示原始 Bangumi 分数。口碑与评分榜只展示已明确放送的作品，评分排序严格按原分数排列。日期不完整时不会断言已经开播，缺失资料仍可在全部已收录中查找。关注人数来自来源收藏状态总数，并非实时热度。</p></details></div>}
      <div className="discovery-result-bar" ref={resultTarget} tabIndex={-1} aria-label="动画查找结果"><span role="status" aria-live="polite">{state.status === 'loading' ? '正在翻开目录…' : state.status === 'ready' ? `本页 ${state.data.results.length} 部${state.data.next ? ' · 还有下一页' : ''}` : '目录未能读取'}</span><div><button type="button" className="discovery-back-filters" onClick={() => { setExpanded(true); root.current.querySelector('.discovery-filter-top')?.scrollIntoView({ block: 'start', behavior: 'instant' }); root.current.querySelector('.discovery-filter-toggle')?.focus({preventScroll:true}) }}>返回筛选 ↑</button>{(filters.length > 0 || params.get('q') || params.get('scope')) && <button type="button" onClick={() => navigateResults(new URLSearchParams())}>恢复默认</button>}<label className="discovery-sort">排序<select aria-label="目录排序" value={params.get('sort') || 'merit'} onChange={event => update({ sort: event.target.value })}><option value="merit" disabled={release === 'upcoming'}>口碑优先</option><option value="newest">放送时间：新到旧</option><option value="oldest">放送时间：旧到新</option><option value="score" disabled={release === 'upcoming'}>Bangumi 评分</option><option value="popular">关注人数</option></select></label></div></div>
      <div className="discovery-results">
      {state.status === 'error' && <DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} reset={() => { if (state.error?.response?.data?.code === 'discovery_cursor_invalid') { const next = new URLSearchParams(params); next.delete('cursor'); navigateResults(next) } else navigateResults(new URLSearchParams()) }} />}
      {state.status === 'loading' && <div className="discovery-skeletons" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <span key={i} />)}</div>}
      {state.status === 'ready' && <DiscoveryJournalProvider items={state.data.results}>{state.data.results.length ? <div className="discovery-grid">{state.data.results.map((item, index) => <article className="discovery-card" key={item.bangumi_id} data-work-id={item.bangumi_id}>
        <span className="discovery-file-label" aria-hidden="true">FILE / {String(index+1).padStart(2, '0')}</span>
        <Link to={item.href} className="discovery-cover-link" state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}><DiscoveryPoster item={item} /><span className="discovery-cover-arrow" aria-hidden="true">↗</span><span className="discovery-sr">查看{item.title}的详情</span></Link>
        <div className="discovery-card-meta"><span>{item.release || item.season || '日期待补'} · {item.type || '类型待补'}{item.release_state === 'upcoming' ? ' · 待播' : item.release_state === 'uncertain' ? ' · 放送待确认' : ''}</span><DiscoveryRating item={item} /></div>
        <h3 title={item.title}><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}>{item.title}</Link></h3><p className="discovery-card-tags">{item.tags.slice(0, 3).join(' / ') || '\u00a0'}</p>
        <div className="discovery-card-bottom"><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}>查看资料 ↗</Link><DiscoveryJournalAction item={item} /></div>
      </article>)}</div> : <div className="discovery-state"><h3>这一页还没有匹配的故事。</h3><p>可以减少筛选条件，或换一个中文名、日文名再找找。部分作品的地区、日期或评分人数尚未补齐。</p><button type="button" onClick={broaden}>扩大到全部已收录</button><button type="button" onClick={() => navigateResults(new URLSearchParams())}>恢复默认</button></div>}
      <div className="discovery-pagination"><span>一页一页翻，不急着找到答案。</span><div><button type="button" disabled={!state.data.previous} onClick={() => page(state.data.previous)}>上一页</button><button type="button" disabled={!state.data.next} onClick={() => page(state.data.next)}>下一页 →</button></div></div></DiscoveryJournalProvider>}
      </div>
    </section>
    <aside className="discovery-journal-strip"><span aria-hidden="true">✳</span><div><small>YOUR PRIVATE PAGES</small><h2>找到的喜欢，也有地方安放。</h2><p>记录、观看安排和片单，接着在你的手账里完成。</p></div><Link to="/dashboard">打开我的手账 ↗</Link></aside>
    <BackToTop theme="memphis" />
  </main>
}
