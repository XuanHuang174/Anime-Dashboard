import PublicLoading from '../components/PublicLoading.jsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import api from '../api/api.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import BackToTop from '../components/BackToTop.jsx'
import WorkPanels, { NextEpisode } from '../components/WorkPanels.jsx'
import useAiring from '../hooks/useAiring.js'
import DiscoveryJournalProvider, { DiscoveryJournalAction } from '../components/DiscoveryJournal.jsx'
import { DiscoveryFailure, DiscoveryPoster } from './Discover.jsx'
import { distinctOriginalTitle, discoveryReturn, validateDiscovery } from '../utils/discovery.js'
import { workRelease } from '../utils/workRelease.js'
import '../styles/discovery.css'
import '../styles/work-overview.css'
import RelatedWorks from '../components/RelatedWorks.jsx'

const emptyTrail = []

export default function DiscoverDetail() {
  const root = useRef(null), location = useLocation(), navigate = useNavigate(), { bangumiId } = useParams()
  const [resource, setState] = useState({ status: 'loading', identity: bangumiId }), [attempt, setAttempt] = useState(0), [expanded, setExpanded] = useState(false)
  const synopsis = useRef(null), [synopsisOverflow,setSynopsisOverflow] = useState(false)
  const state = resource.identity === bangumiId ? resource : { status: 'loading' }
  const { authenticated, checking } = usePublicSession()
  const [active, select] = useState(null)
  const controls = useRef(null)
  const airing = useAiring('tz=Asia%2FShanghai', { work: state.item?.bangumi_id, enabled: state.status === 'ready' })
  const origin = useRef({ id: bangumiId, value: location.state?.discoveryReturn })
  if (origin.current.id !== bangumiId || location.state?.discoveryReturn) origin.current = { id: bangumiId, value: location.state?.discoveryReturn }
  const returnTo = discoveryReturn(origin.current.value)
  const trail = Array.isArray(location.state?.workTrail) ? location.state.workTrail : emptyTrail
  const previous = trail.at(-1)
  const backOne = Number.isInteger(previous) && previous > 0 && <Link to={`/discover/${previous}`} onClick={event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !window.history.state?.idx) return
    event.preventDefault()
    navigate(-1)
  }}>← 上一部</Link>
  const returnLabel = returnTo==='/'||returnTo.startsWith('/?') ? '首页' : returnTo.startsWith('/dashboard') ? '我的日历' : returnTo.startsWith('/pick') ? '帮我选番剧' : returnTo.startsWith('/rankings') ? '榜单与数据' : returnTo.startsWith('/season') ? '本季与放送' : '动画目录'
  useEffect(() => {
    const controller = new AbortController()
    select(location.state?.openAiring ? 'airing' : null)
    setExpanded(false); setState({ status: 'loading', identity: bangumiId }); window.scrollTo({ top: 0, behavior: 'instant' })
    if (!/^[1-9]\d{0,9}$/.test(bangumiId) || Number(bangumiId) > 2147483647) {
      setState({ status: 'error', identity: bangumiId, error: { response: { status: 400, data: { detail: '作品链接不完整，请从公开目录重新选择。' } } } })
      return () => controller.abort()
    }
    api.get(`discovery/${bangumiId}/`, { signal: controller.signal, optionalAuth: true, connectionRetry: false }).then(response => {
      if (!controller.signal.aborted) setState({ status: 'ready', identity: bangumiId, item: validateDiscovery(response.data, Number(bangumiId)).item })
    }).catch(error => { if (!controller.signal.aborted) setState({ status: 'error', identity: bangumiId, error }) })
    return () => controller.abort()
  }, [bangumiId, attempt, location.state?.openAiring])
  useLayoutEffect(() => {
    if (!location.state?.openAiring || state.status !== 'ready' || state.identity !== bangumiId) return
    controls.current.querySelector('#show-airing').focus({ preventScroll: true })
    controls.current.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [state.status, state.identity, bangumiId, location.state?.openAiring])
  useGSAP(() => {
    if (state.status !== 'ready' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    gsap.from('.discovery-detail-art', { y: 10, scale: .985, opacity: .4, duration: .26, clearProps: 'transform,opacity', ease: 'power2.out' })
    gsap.from('.discovery-detail-copy', { y: 8, opacity: .4, duration: .24, delay: .04, clearProps: 'transform,opacity', ease: 'power2.out' })
  }, { scope: root, dependencies: [state.status, bangumiId], revertOnUpdate: true })
  const goBack = event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const index = window.history.state?.idx, sourceIndex = origin.current.value?.index
    if (origin.current.value?.key && Number.isInteger(index) && index > 0) {
      event.preventDefault()
      navigate(Number.isInteger(sourceIndex) && sourceIndex >= 0 && sourceIndex < index ? sourceIndex-index : -1)
    }
  }
  const item = state.item
  const release = item && workRelease(item)
  const status = { upcoming: '待播', uncertain: '放送待确认', released: '已放送' }[item?.release_state]
  useLayoutEffect(() => {
    const node=synopsis.current
    if (!node || expanded) return undefined
    const measure=()=>setSynopsisOverflow(node.scrollHeight>node.clientHeight+1)
    const observer=new ResizeObserver(measure)
    observer.observe(node);measure()
    return ()=>observer.disconnect()
  }, [state.status,bangumiId,expanded])
  return <main className="discovery-page discovery-detail-page" ref={root}>
    <div className="discovery-breadcrumb">{backOne}<Link to={returnTo} onClick={goBack}>← 返回{returnLabel}</Link>{!backOne && <span>发现动画 / 作品资料</span>}</div>
    {state.status === 'loading' && <PublicLoading variant="detail" label="正在读取作品资料" onRetry={() => setAttempt(value => value+1)}/>}
    {state.status === 'error' && <><h1>这一页暂时无法读取</h1><DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} /><Link to={returnTo} onClick={goBack}>继续浏览{returnLabel} →</Link></>}
    {state.status === 'ready' && <DiscoveryJournalProvider items={[item]}>
      <section className="discovery-detail-hero work-overview" aria-labelledby="discovery-work-title">
        <div className="discovery-detail-art"><DiscoveryPoster item={item} detail /></div>
        <div className="discovery-detail-copy">
          <div className="work-identity">
            <h1 id="discovery-work-title">{item.title}</h1>
            {distinctOriginalTitle(item) && <p className="discovery-original">{item.original}</p>}
            <p className="discovery-detail-meta">
              <span>{release.label}{release.quarter && ' · ' + release.quarter}</span>
              <span>{item.type || '类型待补充'}{status && ' · ' + status}</span>
            </p>
          </div>
          <div className="discovery-source-score">
            <strong>{item.score ? <><span aria-hidden="true">★ </span>{item.score.toFixed(1)}</> : '暂无评分'}</strong>
            <a href={item.source_url} target="_blank" rel="noopener noreferrer" aria-label="查看 Bangumi 来源（新窗口）">Bangumi ↗</a>
            <small>{item.rating_count == null ? '评分人数待补充' : item.rating_count.toLocaleString() + ' 人评分'}
              {item.score > 0 && item.rating_count != null && item.rating_count < 100 && ' · 样本较少'}
            </small>
          </div>
          {item.tags.length > 0 && <div className="discovery-detail-tags">
            {item.tags.map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag}</Link>)}
          </div>}
          <NextEpisode data={airing.data} work={item.bangumi_id} onOpen={() => {
            select('airing')
            controls.current.querySelector('#show-airing').focus({ preventScroll: true })
            controls.current.scrollIntoView({ block: 'start', behavior: 'instant' })
          }} />
          <section className="discovery-synopsis" aria-labelledby="discovery-story-title">
            <h2 id="discovery-story-title">作品简介</h2>
            <p id="work-story" ref={synopsis} className={!expanded ? 'is-collapsed' : ''}>
              {item.synopsis.trim() || '简介待补充，可前往 Bangumi 查看作品资料。'}
            </p>
            {synopsisOverflow && <button type="button" aria-expanded={expanded} aria-controls="work-story"
              onClick={() => {
                if (expanded) synopsis.current.scrollIntoView({ block: 'start', behavior: 'instant' })
                setExpanded(value => !value)
              }}>{expanded ? '收起简介 −' : '展开简介 ＋'}</button>}
            {item.synopsis_truncated && <p><a href={item.source_url} target="_blank" rel="noopener noreferrer">在 Bangumi 阅读完整简介 ↗</a></p>}
          </section>
          <div className="discovery-detail-actions"><DiscoveryJournalAction item={item} detail /></div>
        </div>
      </section>
      <WorkPanels {...{ item, airing, authenticated, checking, active, select, controls }} />
      <section className="discovery-continue" aria-labelledby="discovery-continue-title">
        <div className="discovery-section-heading">
          <h2 id="discovery-continue-title">继续探索</h2>
          <article className="discovery-thread is-similar">{item.can_explore !== false && <>
            {!authenticated && <small>登录后继续探索</small>}
            <Link to={`/recommendations/similar?seed=${item.bangumi_id}`}>以这部找相似 ↗</Link>
          </>}</article>
        </div>
        {item.tags.length > 0 && <RelatedWorks key={bangumiId} item={item} origin={origin.current.value} trail={trail} />}
        <div className="discovery-continue-grid">
        <article className="discovery-thread"><h3>按题材查找</h3><div>{item.tags.slice(0, 6).map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag} ↗</Link>)}{!item.tags.length && <Link to="/discover">翻翻番剧精选 ↗</Link>}</div></article>
      </div></section>
      <div className="discovery-detail-end">{backOne}<Link to={returnTo} onClick={goBack}>{backOne ? '回到' + returnLabel + ' ↗' : '← 回到刚才那一页'}</Link></div>
    </DiscoveryJournalProvider>}
    <BackToTop theme="memphis" />
  </main>
}
