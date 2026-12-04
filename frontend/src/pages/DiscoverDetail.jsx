import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import api from '../api/api.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import BackToTop from '../components/BackToTop.jsx'
import DiscoveryJournalProvider, { DiscoveryJournalNote } from '../components/DiscoveryJournal.jsx'
import { DiscoveryFailure, DiscoveryPoster } from './Discover.jsx'
import { discoveryPosition, discoveryReturn, validateDiscovery } from '../utils/discovery.js'
import '../styles/discovery.css'

export default function DiscoverDetail() {
  const root = useRef(null), location = useLocation(), navigate = useNavigate(), { bangumiId } = useParams()
  const [resource, setState] = useState({ status: 'loading', identity: bangumiId }), [attempt, setAttempt] = useState(0), [expanded, setExpanded] = useState(false)
  const state = resource.identity === bangumiId ? resource : { status: 'loading' }
  const { authenticated } = usePublicSession()
  const returnTo = discoveryReturn(location.state?.discoveryReturn)
  useEffect(() => {
    const controller = new AbortController()
    setExpanded(false); setState({ status: 'loading', identity: bangumiId }); window.scrollTo({ top: 0, behavior: 'instant' })
    if (!/^[1-9]\d{0,9}$/.test(bangumiId) || Number(bangumiId) > 2147483647) {
      setState({ status: 'error', identity: bangumiId, error: { response: { status: 400, data: { detail: '作品链接不完整，请从公开目录重新选择。' } } } })
      return () => controller.abort()
    }
    api.get(`discovery/${bangumiId}/`, { signal: controller.signal, optionalAuth: true, connectionRetry: false }).then(response => {
      if (!controller.signal.aborted) setState({ status: 'ready', identity: bangumiId, item: validateDiscovery(response.data, Number(bangumiId)).item })
    }).catch(error => { if (!controller.signal.aborted) setState({ status: 'error', identity: bangumiId, error }) })
    return () => controller.abort()
  }, [bangumiId, attempt])
  useGSAP(() => {
    if (state.status !== 'ready' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const source = discoveryPosition(location.state?.discoveryReturn?.key)
    const rect = source?.coverRect
    const poster = root.current.querySelector('.discovery-detail-art .discovery-poster')
    if (state.item.cover && source?.item === Number(bangumiId) && rect?.viewport === window.innerWidth && rect.top < window.innerHeight && rect.top + rect.height > 0) {
      const target = poster.getBoundingClientRect()
      gsap.fromTo(poster, { x: rect.left-target.left, y: rect.top-target.top, scaleX: rect.width/target.width, scaleY: rect.height/target.height, rotation: 0, transformOrigin: '0 0' },
        { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: -1.5, duration: .38, clearProps: 'transform,transformOrigin', ease: 'power3.inOut' })
    } else gsap.from('.discovery-detail-art', { y: 12, rotation: -2, opacity: .5, duration: .36, clearProps: 'transform,opacity', ease: 'power3.out' })
    gsap.from('.discovery-detail-copy', { y: 10, opacity: .4, duration: .28, clearProps: 'transform,opacity', ease: 'power2.out' })
  }, { scope: root, dependencies: [state.status, bangumiId], revertOnUpdate: true })
  const goBack = event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (location.state?.discoveryReturn?.key && window.history.state?.idx > 0) { event.preventDefault(); navigate(-1) }
  }
  const item = state.item
  const longSynopsis = Boolean(item && (item.synopsis.length > 650 || item.synopsis.split('\n').length > 8))
  return <main className="discovery-page discovery-detail-page" ref={root}>
    <div className="discovery-breadcrumb"><Link to={returnTo} onClick={goBack}>← 返回动画目录</Link><span>发现动画 / 作品资料</span></div>
    {state.status === 'loading' && <div className="discovery-state" role="status">正在翻开这部作品的资料…</div>}
    {state.status === 'error' && <><h1>这一页暂时无法读取</h1><DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} /><Link to={returnTo} onClick={goBack}>继续浏览动画目录 →</Link></>}
    {state.status === 'ready' && <DiscoveryJournalProvider items={[item]}>
      <section className="discovery-detail-hero" aria-labelledby="discovery-work-title">
        <div className="discovery-detail-art"><span className="discovery-tape" aria-hidden="true" /><DiscoveryPoster item={item} detail /><small>PUBLIC WORK / 作品资料</small></div>
        <div className="discovery-detail-copy"><span className="discovery-detail-ribbon">翻到的这一部</span><h1 id="discovery-work-title">{item.title}</h1>{item.original && <p className="discovery-original">{item.original}</p>}
          <p className="discovery-detail-meta">{item.release || item.season || '放送时间待补充'} · {item.type || '类型待补充'}{item.release_state === 'upcoming' ? ' · 待播' : item.release_state === 'uncertain' ? ' · 放送状态待确认' : ''}</p>
          <div className="discovery-detail-tags">{item.tags.map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag}</Link>)}</div>
          <div className="discovery-source-score"><span>Bangumi 来源评分</span><strong>{item.score ? item.score.toFixed(1) : '—'}</strong><small>{item.rating_count == null ? '评分人数待补充' : `${item.rating_count.toLocaleString()} 人评分${item.rating_count < 100 ? ' · 样本较少' : ''}`}</small></div>
          <a className="discovery-story-anchor" href="#discovery-story-title">读读这个故事 ↓</a>
          <div className="discovery-source">资料来自标准作品目录 · <a href={item.source_url} target="_blank" rel="noopener noreferrer">查看 Bangumi 来源 ↗</a></div>
        </div>
      </section>
      <div className="discovery-detail-body"><section className="discovery-synopsis" aria-labelledby="discovery-story-title"><h2 id="discovery-story-title"><span className="discovery-inline-number">02</span> 故事从这里开始</h2><p className={!expanded && longSynopsis ? 'is-collapsed' : ''}>{item.synopsis ? expanded ? item.synopsis : item.synopsis.slice(0, 650) + (item.synopsis.length > 650 ? '…' : '') : '这部作品的简介尚未补充。可以前往来源页面查看资料。'}</p>{longSynopsis && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起简介 −' : '展开简介 ＋'}</button>}{item.synopsis_truncated && <p>简介较长，完整资料可前往 Bangumi 来源页面查看。</p>}</section>
        <DiscoveryJournalNote item={item} />
      </div>
      <section className="discovery-continue" aria-labelledby="discovery-continue-title"><div className="discovery-section-heading"><h2 id="discovery-continue-title"><span>03</span> 沿着这部，继续翻</h2><small>FOLLOW THE THREAD</small></div><div className="discovery-continue-grid">
        <article className="discovery-thread"><small>BY TOPIC / 题材索引</small><h3>留住这次的心情。</h3><p>从故事里的题材，走向下一部。</p><div>{item.tags.slice(0, 6).map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag} ↗</Link>)}{!item.tags.length && <Link to="/discover">翻翻番剧精选 ↗</Link>}</div></article>
        <article className="discovery-thread is-similar"><small>NEXT STORY / 下一条线索</small><h3>喜欢这种故事？</h3><p>{authenticated ? '以这部作品作为参照，寻找相近的故事。' : '登录后，以这部作品为参照继续探索。'}</p><Link to={`/recommendations/similar?seed=${item.bangumi_id}`}>以这部找相似 ↗</Link></article>
      </div></section>
      <div className="discovery-detail-end"><Link to={returnTo} onClick={goBack}>← 回到刚才那一页</Link><span>这一页，读到这里。下一部，接着发现。</span></div>
    </DiscoveryJournalProvider>}
    <BackToTop theme="memphis" />
  </main>
}
