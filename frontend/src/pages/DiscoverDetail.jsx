import PublicLoading from '../components/PublicLoading.jsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import api from '../api/api.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import BackToTop from '../components/BackToTop.jsx'
import {WorkAiring} from '../components/AiringSchedule.jsx'
import DiscoveryJournalProvider, { DiscoveryJournalAction } from '../components/DiscoveryJournal.jsx'
import { DiscoveryFailure, DiscoveryPoster } from './Discover.jsx'
import { distinctOriginalTitle, discoveryReturn, validateDiscovery } from '../utils/discovery.js'
import '../styles/discovery.css'

export default function DiscoverDetail() {
  const root = useRef(null), location = useLocation(), navigate = useNavigate(), { bangumiId } = useParams()
  const [resource, setState] = useState({ status: 'loading', identity: bangumiId }), [attempt, setAttempt] = useState(0), [expanded, setExpanded] = useState(false)
  const synopsis = useRef(null), [synopsisOverflow,setSynopsisOverflow] = useState(false)
  const state = resource.identity === bangumiId ? resource : { status: 'loading' }
  const { authenticated } = usePublicSession()
  const origin = useRef({ id: bangumiId, value: location.state?.discoveryReturn })
  if (origin.current.id !== bangumiId || location.state?.discoveryReturn) origin.current = { id: bangumiId, value: location.state?.discoveryReturn }
  const returnTo = discoveryReturn(origin.current.value)
  const returnLabel = returnTo==='/'||returnTo.startsWith('/?') ? '首页' : returnTo.startsWith('/dashboard') ? '我的日历' : returnTo.startsWith('/pick') ? '帮我选一部' : returnTo.startsWith('/rankings') ? '榜单与数据' : returnTo.startsWith('/season') ? '本季与放送' : '动画目录'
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
  useLayoutEffect(() => {
    const node=synopsis.current
    if (!node || expanded) return undefined
    const measure=()=>setSynopsisOverflow(node.scrollHeight>node.clientHeight+1)
    const observer=new ResizeObserver(measure)
    observer.observe(node);measure()
    return ()=>observer.disconnect()
  }, [state.status,bangumiId,expanded])
  return <main className="discovery-page discovery-detail-page" ref={root}>
    <div className="discovery-breadcrumb"><Link to={returnTo} onClick={goBack}>← 返回{returnLabel}</Link><span>发现动画 / 作品资料</span></div>
    {state.status === 'loading' && <PublicLoading variant="detail" label="正在读取作品资料" onRetry={() => setAttempt(value => value+1)}/>}
    {state.status === 'error' && <><h1>这一页暂时无法读取</h1><DiscoveryFailure error={state.error} retry={() => setAttempt(value => value+1)} /><Link to={returnTo} onClick={goBack}>继续浏览{returnLabel} →</Link></>}
    {state.status === 'ready' && <DiscoveryJournalProvider items={[item]}>
      <section className="discovery-detail-hero" aria-labelledby="discovery-work-title">
        <div className="discovery-detail-art"><span className="discovery-tape" aria-hidden="true" /><DiscoveryPoster item={item} detail /></div>
        <div className="discovery-detail-copy"><h1 id="discovery-work-title">{item.title}</h1>{distinctOriginalTitle(item) && <p className="discovery-original">{item.original}</p>}
          <p className="discovery-detail-meta">{item.release || item.season || '放送时间待补充'} · {item.type || '类型待补充'}{item.release_state === 'upcoming' ? ' · 待播' : item.release_state === 'uncertain' ? ' · 放送状态待确认' : ''}</p>
          <div className="discovery-detail-tags">{item.tags.map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag}</Link>)}</div>
          <div className="discovery-source-score"><span>Bangumi 来源评分</span><strong>{item.score ? item.score.toFixed(1) : '—'}</strong><small>{item.rating_count == null ? '评分人数待补充' : `${item.rating_count.toLocaleString()} 人评分${item.rating_count < 100 ? ' · 样本较少' : ''}`}</small></div>
          <div className="discovery-detail-actions"><DiscoveryJournalAction item={item} detail /></div><a className="discovery-story-anchor" href="#discovery-story-title" onClick={event=>{event.preventDefault();const heading=root.current.querySelector('#discovery-story-title');heading?.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});heading?.focus({preventScroll:true})}}>阅读简介 ↓</a>
          <div className="discovery-source">资料来自标准作品目录 · <a href={item.source_url} target="_blank" rel="noopener noreferrer">查看 Bangumi 来源 ↗</a></div>
        </div>
      </section>
      <div className="discovery-detail-body"><section className="discovery-synopsis" aria-labelledby="discovery-story-title"><h2 id="discovery-story-title" tabIndex={-1}>作品简介</h2><p ref={synopsis} className={!expanded ? 'is-collapsed' : ''}>{item.synopsis || '这部作品的简介尚未补充。可以前往来源页面查看资料。'}</p>{synopsisOverflow && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起简介 −' : '展开简介 ＋'}</button>}{item.synopsis_truncated && <p>简介较长，完整资料可前往 Bangumi 来源页面查看。</p>}</section>
        <WorkAiring key={item.bangumi_id} item={item}/>
      </div>
      <section className="discovery-continue" aria-labelledby="discovery-continue-title"><div className="discovery-section-heading"><h2 id="discovery-continue-title">继续探索</h2></div><div className="discovery-continue-grid">
        <article className="discovery-thread"><h3>按题材查找</h3><div>{item.tags.slice(0, 6).map(tag => <Link key={tag} to={`/discover?${new URLSearchParams({ tag })}`}>{tag} ↗</Link>)}{!item.tags.length && <Link to="/discover">翻翻番剧精选 ↗</Link>}</div></article>
        <article className="discovery-thread is-similar">{item.can_explore === false ? <><p>推荐题材待补充</p><Link to="/discover">继续翻目录 ↗</Link></> : <>{!authenticated && <small>登录后继续探索</small>}<Link to={`/recommendations/similar?seed=${item.bangumi_id}`}>以这部找相似 ↗</Link></>}</article>
      </div></section>
      <div className="discovery-detail-end"><Link to={returnTo} onClick={goBack}>← 回到刚才那一页</Link><span></span></div>
    </DiscoveryJournalProvider>}
    <BackToTop theme="memphis" />
  </main>
}
