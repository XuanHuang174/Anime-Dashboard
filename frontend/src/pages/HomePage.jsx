import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import { SHOWCASE_PATH } from '../utils/publicNavigation.js'
import { homePosition, lastHomePosition } from '../utils/homeScroll.js'
import SiteArtwork from '../components/SiteArtwork.jsx'
import usePublicHomeSection from '../hooks/usePublicHomeSection.js'
import { HomeFeatured, HomeRecords, HomeSearch, HomeSelection } from '../components/HomePublicContent.jsx'
import BackToTop from '../components/BackToTop.jsx'
import {HomeAiring} from '../components/AiringSchedule.jsx'
import HomeBroadcast from '../components/HomeBroadcast.jsx'
import HomeRankings from '../components/HomeRankings.jsx'

gsap.registerPlugin(useGSAP)
let hasPlayedEntrance = false

const explorationEntries = [
  { path: '/recommendations', icon: 'fa-star', title: '为我推荐', description: '从手账里找下一部', color: 'yellow' },
  { path: '/recommendations/similar', icon: 'fa-shuffle', title: '从一部找相似', description: '选一部喜欢的动画' },
  { path: '/recommendations/tags', icon: 'fa-tags', title: '按题材翻一翻', description: '挑几个喜欢的标签', color: 'teal' },
  { path: '/recommendations/credits', icon: 'fa-microphone', title: '人物与制作', description: '角色、声优与团队' },
]

export default function HomePage() {
  const root = useRef(null)
  const location = useLocation()
  const preview = new URLSearchParams(location.search).get('home_preview') === '1'
  const { authenticated, checking } = usePublicSession()
  const selection = usePublicHomeSection('selection')
  const avatar = selection.data?.owner?.avatar
  const [failedAvatar, setFailedAvatar] = useState('')

  useEffect(() => {
    if (!preview || window.parent === window) return undefined
    const notify = () => {
      if (root.current.querySelector('[data-home-loading="true"]') || root.current.dataset.homeLoading === 'true') return
      const states = [root.current, ...root.current.querySelectorAll('[data-home-status]')]
      window.parent.postMessage({ type: 'home-editorial-preview-ready', revision: Number(new URLSearchParams(location.search).get('revision') || 0),
        success: states.every(element => element.dataset.homeStatus === 'ready') }, window.location.origin)
    }
    const observer = new MutationObserver(notify)
    observer.observe(root.current, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-home-loading', 'data-home-status'] })
    notify()
    return () => observer.disconnect()
  }, [preview, location.search, selection.status])

  useGSAP(() => {
    const returning = hasPlayedEntrance || homePosition(location.key) || (location.state?.restoreHome && lastHomePosition())
    if (returning) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const stage = root.current
      const select = selector => stage.querySelectorAll(selector)
      const timeline = gsap.timeline({ onComplete: () => { hasPlayedEntrance = true } })
      timeline.from(select('[data-home-motion="cover"]'), { y: -38, rotation: -0.6, duration: 0.66, ease: 'bounce.out', clearProps: 'transform' }, 0)
        .from(select('[data-home-motion="stripe"]'), { xPercent: 18, opacity: 0.5, duration: 0.42, ease: 'power4.out', clearProps: 'transform,opacity' }, 0.04)
        .from(select('[data-home-motion="title"]'), { y: 18, opacity: 0, duration: 0.48, stagger: 0.055, ease: 'back.out(1.5)', clearProps: 'transform,opacity' }, 0.1)
        .from(select('[data-home-motion="art"]'), { x: 28, opacity: 0, duration: 0.55, ease: 'back.out(1.5)', clearProps: 'transform,opacity' }, 0.18)
        .from(select('[data-home-motion="ticket"]'), { y: 32, rotation: 3, opacity: 0, duration: 0.5, ease: 'back.out(1.5)', clearProps: 'transform,opacity' }, 0.35)
        .from(select('[data-home-motion="index"]'), { y: 25, opacity: 0, duration: 0.4, stagger: 0.045, ease: 'back.out(1.25)', clearProps: 'transform,opacity' }, 0.46)
    })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) hasPlayedEntrance = true
    return () => media.revert()
  }, { scope: root })

  return <main className="public-home-page" ref={root} data-home-loading={selection.status === 'loading' || checking} data-home-status={selection.status}>
    {preview && <div className="public-home-preview-banner" role="status"><strong>首页草稿预览 · 仅本人可见</strong><span>{selection.status === 'error' ? '草稿未能读取，请回到编排面板重新预览。' : '尚未发布到公开首页'}</span></div>}
    <div className="public-home-opening">
      <section className="public-home-hero" aria-labelledby="home-title" data-home-motion="cover">
        <div className="public-home-stripe" data-home-motion="stripe" aria-hidden="true" />
        <div className="public-home-hero-copy">
          <span className="public-home-kicker" data-home-motion="title"><i className="fa-solid fa-star" aria-hidden="true" /> ANIME JOURNAL</span>
          <h1 id="home-title">
            <span data-home-motion="title">从喜欢的动画，</span>
            <span data-home-motion="title">翻开自己的</span>
            <span className="public-home-lastline" data-home-motion="title">下一页。</span>
          </h1>
          <HomeSearch key={location.key} />
        </div>
        <div className="public-home-art-scene" aria-hidden="true" data-home-motion="art">
          <div className="public-home-ring" /><div className="public-home-halftone" />
          <SiteArtwork artwork="home" className="public-home-character" alt="" loading="eager" fetchPriority="high"
            sizes="(max-width: 1328px) 44vw, 563px" />
          <span className="public-home-sticker">喜欢，就记下来！</span>
        </div>
      </section>
      <aside className={`public-home-personal${authenticated ? ' is-member' : ''}`} aria-labelledby="home-journal-title" aria-busy={checking} data-home-motion="ticket">
        <span className="public-home-ticket-icon" aria-hidden="true"><i className="fa-solid fa-bookmark" /></span>
        <div className="public-home-ticket-copy">
          <span className="public-home-ticket-kicker">{authenticated ? 'MY PRIVATE PAGES / 仅自己可见' : 'START YOUR JOURNAL / 从这一页开始'}</span>
          <h2 id="home-journal-title">{authenticated ? '下一页，继续写你的喜欢。' : '给每一份喜欢，留个位置。'}</h2>
          <p>{checking ? '正在确认登录状态…' : authenticated ? '记录 · 观看计划 · 回顾 · 片单 · 关注' : '建立自己的手账，记录与管理都在这里。'}</p>
        </div>
        <div className="public-home-ticket-action">
          <Link className="public-home-ticket-pick" to="/pick"><i className="fa-solid fa-dice" aria-hidden="true" /> 帮我选三部</Link>
          <Link className="public-home-action" to="/dashboard" state={{ fromHomeTicket: true }}>
            {authenticated ? '回到我的手账' : '开始我的手账'} <span aria-hidden="true">→</span>
          </Link>
        </div>
      </aside>
    </div>
    {!preview && <div className="home-boards">
      <HomeBroadcast />
      <HomeRankings />
    </div>}
    <HomeSelection resource={selection} />
    <section className="public-home-section" id="explore" aria-labelledby="home-explore-title">
      <div className="public-home-section-title">
        <h2 id="home-explore-title">从你的喜欢出发</h2>
        {!authenticated && !checking && <span className="home-explore-login">登录后探索</span>}
      </div>
      <div className="public-home-explore-grid">{explorationEntries.map(entry =>
        <Link className={`public-home-explore${entry.color ? ` is-${entry.color}` : ''}`} to={entry.path}
          key={entry.path} aria-label={entry.title} data-home-motion="index">
          <span className="public-home-index-top" aria-hidden="true"><i className={`fa-solid ${entry.icon}`} /><b>↗</b></span>
          <h3>{entry.title}</h3><p>{entry.description}</p>
        </Link>)}</div>
    </section>
    <section className="public-home-section public-home-public" aria-labelledby="home-read-title">
      <div className="public-home-section-title"><h2 id="home-read-title">别人的一页</h2></div>
      <div className="public-home-reading-grid">
        <Link to={SHOWCASE_PATH} className="public-home-feature">
          <span className="public-home-feature-ring">{avatar && avatar !== failedAvatar
            ? <img src={avatar} alt="XHcode 的头像" loading="lazy" onError={() => setFailedAvatar(avatar)} />
            : <span aria-label="XHcode">XH</span>}</span>
          <div><h3>站长的公开记录</h3><p>翻看评分与观看感想</p></div>
          <b aria-hidden="true">↗</b>
        </Link>
        <div className="public-home-public-links">
          <Link to="/featured">
            <svg viewBox="0 0 80 80" aria-hidden="true" fill="#fffdfa" stroke="#111" strokeWidth="3" strokeLinejoin="round">
              <g transform="rotate(-9 40 40)">
                <path d="M10 19h24q6 0 6 5 0-5 6-5h24v47H46q-4 0-6 4-2-4-6-4H10z" fill="#4ecdc4"/>
                <path d="M14 13h17q6 0 9 5 3-5 9-5h17v46H49q-6 0-9 5-3-5-9-5H14zM40 18v46"/>
                <path d="M20 23h13v14H20z" fill="#ff8fab"/>
                <path d="M20 44h14m-14 7h10m17-15h13m-13 7h13m-13 7h9"/>
              </g>
              <path d="m57 3 4 10 11 1-8 7 2 11-9-6-10 6 3-11-9-7 12-1z" fill="#ffe66d"/>
            </svg>
            <div><h3>精选专栏</h3><p>跟着推荐发现动画</p></div>
            <b aria-hidden="true">↗</b>
          </Link>
          <Link to="/universe">
            <svg viewBox="0 0 80 80" aria-hidden="true" fill="#fffdfa" stroke="#111" strokeWidth="3" strokeLinejoin="round">
              <circle cx="39" cy="41" r="25" fill="#ffabc1"/>
              <path d="M23 37q3-10 13-12" fill="none" stroke="white" strokeWidth="5" strokeLinecap="round"/>
              <path d="M15 48C-17 88 91 34 63 32l-3-5C112 18-12 99 4 56q3-6 10-13z"/>
              <path d="m61 3 3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#4ecdc4"/>
              <circle cx="12" cy="18" r="4"/><circle cx="68" cy="62" r="5" fill="#4ecdc4"/>
            </svg>
            <div><h3>番剧共创宇宙</h3><p>逛逛大家分享的公开手账</p></div>
            <b aria-hidden="true">↗</b>
          </Link>
        </div>
      </div>
    </section>
    <HomeRecords selection={selection.data?.selection} preferences={selection.data?.owner?.rating_preferences} />
    <HomeFeatured />
    {!preview && <HomeAiring />}
    <section className="public-home-season" aria-labelledby="home-season-title">
      <h2 id="home-season-title"><i className="fa-solid fa-calendar-days" aria-hidden="true" /> 这一季，接着看</h2>
      <div><Link to="/season">挑选本季作品 ↗</Link><Link to="/season?view=week">查看本周放送 ↗</Link></div>
    </section>
    <p className="public-home-credit">首页插画：X / @yng_hoti</p>
    <BackToTop theme="memphis" />
  </main>
}
