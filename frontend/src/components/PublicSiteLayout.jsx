import { useLayoutEffect } from 'react'
import { Link, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { PublicSessionContext, usePublicSession } from '../hooks/usePublicReturn.js'
import { EXPLORE_PATH, SHOWCASE_PATH } from '../utils/publicNavigation.js'
import '../styles/public-site.css'

export default function PublicSiteLayout() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const session = usePublicSession()
  const exploring = location.pathname === '/' && location.hash === '#explore'

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (location.pathname === '/' && location.hash === '#explore') {
        document.getElementById('explore')?.scrollIntoView({ block: 'start' })
      } else if (navigationType !== 'POP') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [location.pathname, location.hash, navigationType])

  return <PublicSessionContext.Provider value={session}>
    <div className="public-site-layout">
    <a className="public-site-skip" href="#public-content">跳到主要内容</a>
    <header className="public-site-nav">
      <div className="public-site-nav__inner">
        <Link className="public-site-brand" to="/" aria-label="番剧汇总首页">
          <i className="fa-solid fa-book-open" aria-hidden="true" />
          <span>番剧汇总<small>个人手账 · 动画探索</small></span>
        </Link>
        <nav aria-label="网站导航">
          <Link to="/" aria-current={location.pathname === '/' && !exploring ? 'page' : undefined}>首页</Link>
          <Link to={EXPLORE_PATH} aria-current={exploring ? 'location' : undefined}>发现动画</Link>
          <Link to="/universe" aria-current={location.pathname === '/universe' ? 'page' : undefined}>手账广场</Link>
          <Link className="public-site-journal-link" to="/dashboard">我的手账 <span aria-hidden="true">↗</span></Link>
        </nav>
      </div>
    </header>
    <div id="public-content"><Outlet /></div>
    <footer className="public-site-footer">
      <span>发现喜欢的动画，写进自己的手账。</span>
      <div><Link to={SHOWCASE_PATH}>站长的手账</Link><Link to="/featured">精选专栏</Link>
        <a href="https://github.com/XuanHuang174/Anime-Dashboard" target="_blank" rel="noopener noreferrer">项目与来源 ↗</a></div>
    </footer>
    </div>
  </PublicSessionContext.Provider>
}
