import SearchableSelect from '../components/SearchableSelect.jsx'
import WorkspaceDisclosure from '../components/WorkspaceDisclosure.jsx'
import PublicLoading from '../components/PublicLoading.jsx'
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
  const [composing, setComposing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0), [resource, setState] = useState({ status: 'loading', query: location.search })
  const state = resource.query === location.search ? resource : { status: 'loading', data: null, error: null }
  const [options, setOptions] = useState({ tags: [], types: ['TV', 'OVA', '剧场版', 'WEB', '短片', '动态漫画'] })
  const saved = discoveryPosition(location.key)
  useEffect(() => setText(params.get('q') || ''), [location.search])
  useEffect(() => {
    if (composing || text.trim() === (params.get('q') || '')) return undefined
    const timer = setTimeout(() => update({ q: text.trim() }, true), 450)
    return () => clearTimeout(timer)
  }, [text, composing, location.search])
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
    // A quick filter click can arrive before the search debounce finishes.
    const changes = composing ? values : { q: text.trim(), ...values }
    Object.entries(changes).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key))
    navigateResults(next, replace, !replace)
  }
  const page = token => { const next = new URLSearchParams(params); token ? next.set('cursor', token) : next.delete('cursor'); navigateResults(next) }
  const filters = ['tag', 'year', 'quarter', 'type', 'region', 'release', 'min_votes'].filter(key => params.get(key))
  const policy = state.data?.policy
  const criteria = policy ? [
    policy.region && policy.region !== 'any' && (policy.region === 'unknown' ? '地区待补充' : policy.region),
    policy.ranking_released_only ? '仅已放送' : ({ released: '已放送', upcoming: '待播', all: '不限放送状态' })[policy.release],
    Number(policy.min_votes) > 0 && `≥ ${policy.min_votes} 人评分`,
    policy.recent_grace && '近 30 天新番宽限',
  ].filter(Boolean) : []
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
    <section className="discovery-opening" aria-labelledby="discovery-title">
      <div className="workspace-title"><h1 id="discovery-title">动画目录</h1></div>
      <form className="discovery-search" role="search" onSubmit={event => {
        event.preventDefault()
        if (!composing) update({ q: text.trim() })
      }}>
        <label className="discovery-sr" htmlFor="discovery-query">查找动画</label>
        <input id="discovery-query" type="search" value={text} maxLength={120}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={event => { setText(event.currentTarget.value); setComposing(false) }}
          onChange={event => setText(event.target.value)}
          placeholder="中日文名或 Bangumi ID" enterKeyHint="search" />
        <button type="submit"><i className="fa-solid fa-magnifying-glass" aria-hidden="true" />搜索</button>
      </form>
      <Link className="public-pick-tool" to="/pick"><i className="fa-solid fa-dice" aria-hidden="true" />帮我选三部</Link>
    </section>
    <section aria-labelledby="discovery-catalog-title" className="discovery-catalog">
      <h2 id="discovery-catalog-title" className="discovery-sr">作品筛选与结果</h2>
      <div className="workspace-catalog-controls"><div className="discovery-scope" aria-label="目录范围">{[['curated', '番剧精选'], ['all', '全部已收录']].map(([value, label]) => <button type="button" key={value} aria-pressed={scope === value} onClick={() => update({ scope: value, region: '', min_votes: '', release: '', sort: value === 'all' ? 'newest' : 'merit' })}>{label}</button>)}</div>
      <div className="discovery-filter-top"><div className="discovery-tabs" aria-label="快捷题材">{DISCOVERY_QUICK_TAGS.map(tag => <button type="button" key={tag} aria-pressed={(params.get('tag') || '') === tag} onClick={() => update({ tag })}>{tag || '全部'}</button>)}</div><button type="button" className="discovery-filter-toggle" aria-expanded={expanded} aria-controls="discovery-filters" onClick={() => setExpanded(value => !value)}><i className="fa-solid fa-sliders" aria-hidden="true" /> 更多筛选{filters.length > 0 ? ` ${filters.length}` : ''}</button></div>
      </div>
      <div id="discovery-filters" className="discovery-filters" hidden={!expanded}>
        <div className="workspace-topic-field"><label htmlFor="discovery-topic">全部题材</label><SearchableSelect id="discovery-topic" label="全部题材" value={params.get('tag') || ''} onChange={tag => update({tag})} options={options.tags} allOption={{value:'',label:'不限题材'}} searchPlaceholder="搜索题材" contained/></div>
        <label>放送年份<input type="number" inputMode="numeric" min="1000" max="9999" placeholder="例如 2026" key={params.get('year') || 'any'} defaultValue={params.get('year') || ''} onBlur={event => { if (event.target.value !== (params.get('year') || '')) update({ year: event.target.value }) }} onKeyDown={event => { if (event.key === 'Enter') event.target.blur() }} /></label>
        <label>放送季度<select aria-label="放送季度" value={params.get('quarter') || ''} onChange={event => update({ quarter: event.target.value })}><option value="">不限季度</option>{['冬季 / 1—3 月', '春季 / 4—6 月', '夏季 / 7—9 月', '秋季 / 10—12 月'].map((label, i) => <option key={label} value={i+1}>{label}</option>)}</select></label>
        <label>作品类型<select aria-label="作品类型" value={params.get('type') || ''} onChange={event => update({ type: event.target.value })}><option value="">全部类型</option>{options.types.map(type => <option key={type}>{type}</option>)}</select></label>
        <label>作品地区<select aria-label="作品地区" value={params.get('region') || (scope === 'curated' ? '日本' : 'any')} onChange={event => update({ region: event.target.value || 'any' })}><option value="any">不限地区</option>{(options.regions || ['日本', '中国大陆', '美国', '法国', '英国', '韩国']).map(region => <option key={region}>{region}</option>)}<option value="unknown">地区待补充</option></select></label>
        <label>放送状态<select aria-label="放送状态" value={release} onChange={event => update({ release: event.target.value, ...(event.target.value === 'upcoming' ? { sort: 'newest', min_votes: '0' } : {}) })}><option value="released">已放送</option><option value="upcoming">待播</option><option value="all">不限状态</option></select></label>
        <label>评分人数<select aria-label="评分人数" value={params.get('min_votes') || (scope === 'curated' && release !== 'upcoming' && !params.get('q') ? '100' : '0')} onChange={event => update({ min_votes: event.target.value })}><option value="0">不限人数</option>{[100, 200, 500].map(count => <option key={count} value={count}>至少 {count} 人</option>)}</select></label>
      </div>
      <div className="discovery-result-bar" ref={resultTarget} tabIndex={-1} aria-label="动画查找结果">
        <span className="catalog-count" role="status" aria-live="polite">
          {state.status === 'loading' ? '查找中…' : state.status === 'ready'
            ? <>本页 <strong>{state.data.results.length}</strong> 部{state.data.next && <span>还有下一页</span>}</>
            : '目录未能读取'}
        </span>
        <div className="discovery-policy">
          {policy && <span className="catalog-criteria">{criteria.join(' · ')}</span>}
          <WorkspaceDisclosure label="来源与规则">
            <p>番剧精选限来源标明地区与正式类型的作品，排除已标明的广告、MV、宣传片和总集篇。资料不全的作品可在全部已收录中查找。</p>
            <p>按名称搜索时，先看完全匹配，再看开头匹配和包含匹配。同一匹配程度内按所选方式排序。未输入关键词时，口碑和评分排序仅展示已确认放送的作品。</p>
            <p>口碑优先按 100 人、7 分的基准平滑计算，评分排序使用 Bangumi 原分。卡片显示原分。关注人数来自来源收藏状态总数，不能代表实时热度。</p>
          </WorkspaceDisclosure>
        </div>
        <div className="catalog-actions">
          <button type="button" className="discovery-back-filters" aria-label="返回筛选" onClick={() => {
            setExpanded(true)
            root.current.querySelector('.discovery-filter-top')?.scrollIntoView({ block: 'start', behavior: 'instant' })
            root.current.querySelector('.discovery-filter-toggle')?.focus({ preventScroll: true })
          }}><span>返回</span>筛选 ↑</button>
          {location.search && <button type="button" onClick={() => navigateResults(new URLSearchParams())}>恢复默认</button>}
          <label className="discovery-sort"><span>排序</span>
            <select aria-label="目录排序" value={params.get('sort') || (release === 'upcoming' ? 'newest' : 'merit')} onChange={event => update({ sort: event.target.value })}>
              <option value="merit" disabled={release === 'upcoming'}>口碑优先</option>
              <option value="newest">放送新到旧</option>
              <option value="oldest">放送旧到新</option>
              <option value="score" disabled={release === 'upcoming'}>评分优先</option>
              <option value="popular">关注人数</option>
            </select>
          </label>
        </div>
      </div>
      <div className="discovery-results">
      {state.status === 'error' && <DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} reset={() => { if (state.error?.response?.data?.code === 'discovery_cursor_invalid') { const next = new URLSearchParams(params); next.delete('cursor'); navigateResults(next) } else navigateResults(new URLSearchParams()) }} />}
      {state.status === 'loading' && <PublicLoading variant="posters" label="正在查找动画" onRetry={() => setAttempt(value => value+1)}/>}
      {state.status === 'ready' && <DiscoveryJournalProvider items={state.data.results}>{state.data.results.length ? <div className="discovery-grid">{state.data.results.map((item, index) => <article className="discovery-card" key={item.bangumi_id} data-work-id={item.bangumi_id}>

        <Link to={item.href} className="discovery-cover-link" state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}><DiscoveryPoster item={item} /><span className="discovery-cover-arrow" aria-hidden="true">↗</span><span className="discovery-sr">查看{item.title}的详情</span></Link>
        <div className="discovery-card-meta"><span>{item.release || item.season || '日期待补'} · {item.type || '类型待补'}{item.release_state === 'upcoming' ? ' · 待播' : item.release_state === 'uncertain' ? ' · 放送待确认' : ''}</span><DiscoveryRating item={item} /></div>
        <h3 title={item.title}><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}>{item.title}</Link></h3><p className="discovery-card-tags">{item.tags.slice(0, 3).join(' / ') || '\u00a0'}</p>
        <div className="discovery-card-bottom"><Link to={item.href} state={{ discoveryReturn: { pathname: location.pathname, search: location.search, key: location.key, index: window.history.state?.idx } }}>查看资料 ↗</Link><DiscoveryJournalAction item={item} secondary compact /></div>
      </article>)}</div> : <div className="discovery-state"><h3>这一页还没有匹配的故事。</h3><p>可以减少筛选条件，或换一个中文名、日文名再找找。部分作品的地区、日期或评分人数尚未补齐。</p><button type="button" onClick={broaden}>扩大到全部已收录</button><button type="button" onClick={() => navigateResults(new URLSearchParams())}>恢复默认</button></div>}
      <div className="discovery-pagination"><span>以当前筛选结果为准</span><div><button type="button" disabled={!state.data.previous} onClick={() => page(state.data.previous)}>上一页</button><button type="button" disabled={!state.data.next} onClick={() => page(state.data.next)}>下一页 →</button></div></div></DiscoveryJournalProvider>}
      </div>
    </section>
    <aside className="discovery-journal-strip"><span aria-hidden="true">✳</span><div><small>我的手账</small><h2>记录到我的手账</h2><p>记录、观看安排和片单，接着在你的手账里完成。</p></div><Link to="/dashboard">打开我的手账 ↗</Link></aside>
    <BackToTop theme="memphis" />
  </main>
}
