import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import { SHOWCASE_PATH } from '../utils/publicNavigation.js'
import SiteArtwork from '../components/SiteArtwork.jsx'
import usePublicHomeSection from '../hooks/usePublicHomeSection.js'
import { HomeFeatured, HomeRecords, HomeSearch, HomeSelection } from '../components/HomePublicContent.jsx'
import BackToTop from '../components/BackToTop.jsx'

gsap.registerPlugin(useGSAP)
let hasPlayedEntrance = false

const explorationEntries = [
  { path: '/recommendations', icon: 'fa-star', label: 'FOR YOU', title: '为我推荐', lines: ['把我的喜欢', '变成线索'], description: '用你的手账，找到下一部。', color: 'yellow' },
  { path: '/recommendations/similar', icon: 'fa-shuffle', label: 'STORY', title: '从一部找相似', lines: ['从一部', '找相似'], description: '沿着喜欢的故事，继续发现。' },
  { path: '/recommendations/tags', icon: 'fa-tags', label: 'MOOD', title: '按题材翻一翻', lines: ['按题材', '翻一翻'], description: '今天的心情，适合哪种故事？', color: 'teal' },
  { path: '/recommendations/credits', icon: 'fa-microphone', label: 'CREATORS', title: '人物与制作', lines: ['跟着声音', '遇见创作'], description: '人物、声优与熟悉的团队。' },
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
    const returning = hasPlayedEntrance
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      if (returning) {
        gsap.from('.public-home-personal', { y: 8, opacity: 0.85, duration: 0.18,
          ease: 'power2.out', clearProps: 'transform,opacity' })
        return
      }
      const stage = root.current
      const select = selector => stage.querySelectorAll(selector)
      const timeline = gsap.timeline({ onComplete: () => { hasPlayedEntrance = true } })
      timeline.from(select('[data-home-motion="panel-left"]'), { xPercent: -12, opacity: 0.5, duration: 0.42, ease: 'power4.out', clearProps: 'transform,opacity' }, 0)
        .from(select('[data-home-motion="panel-right"]'), { xPercent: 18, opacity: 0.5, duration: 0.42, ease: 'power4.out', clearProps: 'transform,opacity' }, 0.04)
        .from(select('[data-home-motion="title"]'), { y: 24, rotation: -2, opacity: 0, duration: 0.48, stagger: 0.055, ease: 'back.out(1.45)', clearProps: 'transform,opacity' }, 0.1)
        .from(select('[data-home-motion="art"]'), { y: 35, x: 28, scale: 0.83, rotation: 8, opacity: 0, duration: 0.68, ease: 'back.out(1.7)', clearProps: 'transform,opacity' }, 0.18)
        .from(select('[data-home-motion="ticket"]'), { y: 32, rotation: 3, opacity: 0, duration: 0.5, ease: 'back.out(1.5)', clearProps: 'transform,opacity' }, 0.35)
        .from(select('[data-home-motion="index"]'), { y: 25, opacity: 0, duration: 0.4, stagger: 0.045, ease: 'back.out(1.25)', clearProps: 'transform,opacity' }, 0.46)
    })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) hasPlayedEntrance = true
    return () => media.revert()
  }, { scope: root })

  return <main className="public-home-page" ref={root} data-home-loading={selection.status === 'loading' || checking} data-home-status={selection.status}>
    {preview && <div className="public-home-preview-banner" role="status"><strong>首页草稿预览 · 仅本人可见</strong><span>{selection.status === 'error' ? '草稿未能读取，请回到编排面板重新预览。' : '尚未发布到公开首页'}</span></div>}
    <div className="public-home-intro"><span>ANIME × MY JOURNAL</span><p>今天，也有值得记下的喜欢。</p><i aria-hidden="true" /><small>翻开新的一页 ↙</small></div>
    <div className="public-home-opening">
      <section className="public-home-hero" aria-labelledby="home-title">
        <div className="public-home-color-left" data-home-motion="panel-left" aria-hidden="true" />
        <div className="public-home-color-right" data-home-motion="panel-right" aria-hidden="true" />
        <span className="public-home-hole is-top" aria-hidden="true" /><span className="public-home-hole is-bottom" aria-hidden="true" />
        <div className="public-home-hero-copy">
          <span className="public-home-kicker" data-home-motion="title">个人手账 / 动画探索</span>
          <h1 id="home-title"><span className="public-home-blackline" data-home-motion="title">从喜欢的动画，</span><br /><span className="public-home-paperline" data-home-motion="title">翻开自己的</span><br /><span className="public-home-lastline" data-home-motion="title">下一页<span className="public-home-stop">。</span></span></h1>
          <p data-home-motion="title">沿着故事、题材与创作者，<br />发现下一部，也留下这一刻。</p>
          <Link className="public-home-action" to={SHOWCASE_PATH} data-home-motion="title">翻看站长的手账 <span aria-hidden="true">↗</span></Link>
        </div>
        <div className="public-home-art-scene" aria-hidden="true" data-home-motion="art">
          <div className="public-home-ring" /><div className="public-home-halftone" /><div className="public-home-art-star" />
          <SiteArtwork artwork="home" className="public-home-character" alt="" loading="eager" fetchPriority="high"
            sizes="(max-width: 760px) 82vw, (max-width: 1328px) 46vw, 600px" />
          <span className="public-home-art-caption">KEEP THE GOOD SCENES.</span><span className="public-home-sticker">喜欢，就记下来！</span>
        </div>
        <span className="public-home-side-label" aria-hidden="true">DISCOVER · WATCH · REMEMBER</span>
      </section>
      <aside className={`public-home-personal${authenticated ? ' is-member' : ''}`} aria-labelledby="home-journal-title" aria-busy={checking} data-home-motion="ticket">
        <span className="public-home-ticket-icon" aria-hidden="true"><i className="fa-solid fa-bookmark" /></span>
        <div className="public-home-ticket-copy">
          <span className="public-home-ticket-kicker">{authenticated ? 'MY PRIVATE PAGES / 仅自己可见' : 'START YOUR JOURNAL / 从这一页开始'}</span>
          <h2 id="home-journal-title">{authenticated ? '下一页，继续写你的喜欢。' : '给每一份喜欢，留个位置。'}</h2>
          <p>{checking ? '正在确认登录状态…' : authenticated ? '记录 · 观看计划 · 回顾 · 片单 · 关注' : '建立自己的手账，记录与管理都在这里。'}</p>
        </div>
        <div className="public-home-ticket-action"><Link className="public-home-action" to="/dashboard">{authenticated ? '回到我的手账' : '开始我的手账'} <span aria-hidden="true">→</span></Link></div>
      </aside>
    </div>
    <HomeSearch />
    <HomeSelection resource={selection} />
    <section className="public-home-section" id="explore" aria-labelledby="home-explore-title">
      <div className="public-home-section-title"><h2 id="home-explore-title">从你的喜欢出发</h2><p>四条线索，接着翻 ↓</p></div>
      <div className="public-home-explore-grid">{explorationEntries.map(entry => <Link className={`public-home-explore${entry.color ? ` is-${entry.color}` : ''}`} to={entry.path} key={entry.path} aria-label={entry.title} data-home-motion="index">
        <span className="public-home-index-top"><i className={`fa-solid ${entry.icon}`} aria-hidden="true" /><span>{entry.label}</span><b aria-hidden="true">↗</b></span>
        <h3 aria-label={entry.title}>{entry.lines.map(line => <span key={line}>{line}</span>)}</h3><p>{entry.description}</p>
        {!authenticated && !checking && <small>登录后探索</small>}
      </Link>)}</div>
    </section>
    <HomeRecords selection={selection.data?.selection} preferences={selection.data?.owner?.rating_preferences} />
    <section className="public-home-section public-home-public" aria-labelledby="home-read-title">
      <div className="public-home-section-title"><h2 id="home-read-title">别人的一页，也许正合你意。</h2><p>PUBLIC PAGES ↗</p></div>
      <div className="public-home-reading-grid">
        <Link to={SHOWCASE_PATH} className="public-home-feature"><span className="public-home-label">站长的公开记录</span><h3>把看过的故事，<br />写成有温度的手账。</h3><div><span>作品 · 评分 · 观看感受</span><b>翻看完整手账 ↗</b></div><span className="public-home-feature-ring">{avatar && avatar !== failedAvatar ? <img src={avatar} alt="XHcode 的头像" loading="lazy" onError={() => setFailedAvatar(avatar)} /> : <span aria-label="XHcode">XH</span>}</span></Link>
        <div className="public-home-public-links">
          <Link to="/featured"><span className="public-home-link-mark" aria-hidden="true">READ</span><div><span>精选专栏</span><h3>读一段推荐，遇见一部动画。</h3></div><b aria-hidden="true">↗</b></Link>
          <Link to="/universe"><span className="public-home-link-mark" aria-hidden="true">MEET</span><div><span>番剧共创宇宙</span><h3>也翻一翻，更多人的喜欢。</h3></div><b aria-hidden="true">↗</b></Link>
        </div>
      </div>
    </section>
    <section className="public-home-season" aria-labelledby="home-season-title"><div><span>SEASON NOTES / 选片与放送</span><h2 id="home-season-title">这一季，想留住哪些故事？</h2><p>从已收录的本季作品出发，再翻翻来源星期表。</p></div><div><Link to="/season">挑选本季作品 ↗</Link><Link to="/season?view=week">查看本周放送 ↗</Link></div></section>
    <section className="public-home-season public-home-rankings" aria-labelledby="home-rankings-title"><div><span>RANKINGS & DATA / 榜单与数据探索</span><h2 id="home-rankings-title">看看口碑，也看看样本。</h2><p>从公共榜单找到线索，沿着完整数据继续发现。</p></div><div><Link to="/rankings">翻翻口碑榜 ↗</Link><Link to="/rankings?view=score">查看评分榜 ↗</Link><Link to="/rankings?view=follow">查看关注榜 ↗</Link><Link to="/rankings?view=data">探索作品数据 ↗</Link></div></section>
    <HomeFeatured />
    <div className="public-home-ribbon"><span>把喜欢留在这里。</span><span aria-hidden="true">YOUR NEXT PAGE STARTS HERE ↗</span></div>
    <p className="public-home-credit">首页插画：X / @yng_hoti</p>
    <BackToTop theme="memphis" />
  </main>
}
