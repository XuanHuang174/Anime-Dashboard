import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import { SHOWCASE_PATH } from '../utils/publicNavigation.js'

gsap.registerPlugin(useGSAP)
let hasPlayedEntrance = false

const explorationEntries = [
  { path: '/recommendations/similar', icon: 'fa-shuffle', title: '从一部找相似', description: '沿着喜欢的故事，继续发现。' },
  { path: '/recommendations/tags', icon: 'fa-tags', title: '按题材翻一翻', description: '从这次想看的题材出发。' },
  { path: '/recommendations/credits', icon: 'fa-microphone', title: '人物与制作', description: '跟随熟悉的声音与创作团队。' },
  { path: '/recommendations', icon: 'fa-star', title: '为我推荐', description: '让自己的手账成为选片线索。' },
]

export default function HomePage() {
  const root = useRef(null)
  const { authenticated, checking } = usePublicSession()

  useGSAP(() => {
    if (hasPlayedEntrance) return undefined
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from('.public-home-entrance', { y: 18, opacity: 0, duration: 0.45,
        stagger: 0.055, ease: 'power2.out', clearProps: 'transform,opacity',
        onComplete: () => { hasPlayedEntrance = true } })
    })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) hasPlayedEntrance = true
    return () => media.revert()
  }, { scope: root })

  return <main className="public-home-page" ref={root}>
    <div className="public-home-intro public-home-entrance"><span>翻开新的一页</span><p>发现喜欢的动画，写进自己的手账。</p></div>
    <div className="public-home-opening">
      <section className="public-home-hero public-home-entrance" aria-labelledby="home-title">
        <span className="public-home-kicker">个人手账 / 动画探索</span>
        <h1 id="home-title">从喜欢的动画，<br />翻开自己的下一页。</h1>
        <p>读一段观看感受，沿着题材、系列与创作者探索，再把喜欢留下。</p>
        <Link className="public-home-action" to={SHOWCASE_PATH}>翻看主理人手账 <span aria-hidden="true">→</span></Link>
        <div className="public-home-stickers" aria-hidden="true"><span>记录</span><span>探索</span><span>我的喜欢</span></div>
      </section>
      <aside className={`public-home-personal public-home-entrance${authenticated ? ' is-member' : ''}`} aria-labelledby="home-journal-title" aria-busy={checking}>
        <span className="public-home-kicker">{authenticated ? '仅自己可见 / 我的手账' : '你的个人手账'}</span>
        <h2 id="home-journal-title">{authenticated ? <>下一页，<br />继续写你的喜欢。</> : <>把喜欢，<br />写成自己的记录。</>}</h2>
        <p>{checking ? '正在确认登录状态…' : '记录、计划、回顾、片单与关注，都在你的手账里。'}</p>
        <Link className="public-home-action" to="/dashboard">{authenticated ? '回到我的手账' : '开始我的手账'} <span aria-hidden="true">→</span></Link>
      </aside>
    </div>
    <section className="public-home-section public-home-entrance" id="explore" aria-labelledby="home-explore-title">
      <div className="public-home-section-title"><h2 id="home-explore-title">从你的喜欢出发</h2><p>四种探索方式</p></div>
      <div className="public-home-explore-grid">{explorationEntries.map(entry => <Link className="public-home-explore" to={entry.path} key={entry.path}>
        <i className={`fa-solid ${entry.icon}`} aria-hidden="true" /><h3>{entry.title}</h3><p>{entry.description}</p>
        {!authenticated && !checking && <small>登录后探索</small>}
      </Link>)}</div>
    </section>
    <section className="public-home-section public-home-entrance" aria-labelledby="home-read-title">
      <div className="public-home-section-title"><h2 id="home-read-title">翻一翻，更多人的喜欢</h2></div>
      <div className="public-home-reading-grid">
        <Link to={SHOWCASE_PATH} className="public-home-reading"><span>主理人的公开记录</span><h3>从完整手账里，挑下一部想看的动画。</h3><p>浏览已公开收录的作品、个人评分与观看感想。</p><b>查看完整手账 →</b></Link>
        <Link to="/featured" className="public-home-reading"><span>精选专栏</span><h3>读一段推荐，遇见一部动画。</h3><p>从已公开的推荐与评价中，找到新的观看视角。</p><b>浏览精选专栏 →</b></Link>
        <Link to="/universe" className="public-home-reading"><span>番剧共创宇宙</span><h3>也翻一翻，别人的手账。</h3><p>查看其他用户选择公开的个人记录。</p><b>进入手账广场 →</b></Link>
      </div>
    </section>
  </main>
}
