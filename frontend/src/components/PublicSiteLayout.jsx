import { useLayoutEffect } from 'react'
import { Link, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { PublicSessionContext, usePublicSession } from '../hooks/usePublicReturn.js'
import { EXPLORE_PATH, SHOWCASE_PATH } from '../utils/publicNavigation.js'
import '../styles/public-site.css'
import '../styles/public-workspace.css'
import { beginHomeRestore, endHomeRestore, homePosition, lastHomePosition, rememberHome } from '../utils/homeScroll.js'
import { usePublicPositionRestore } from '../hooks/usePublicHistory.js'
import { prefetchPublicRoute } from '../utils/publicRouteModules.js'
import SiteFeedbackLink from './SiteFeedbackLink.jsx'

function restoreTicket(ticket) {
  const link = ticket?.querySelector('.public-home-action')
  if (!link || document.activeElement !== document.body) return
  const bounds = link.getBoundingClientRect()
  const navBottom = document.querySelector('.public-site-nav')?.getBoundingClientRect().bottom ?? 0
  if (bounds.bottom <= navBottom || bounds.top >= window.innerHeight) return
  link.focus({ preventScroll: true })
  ticket.classList.add('is-restored')
}

export default function PublicSiteLayout() {
  usePublicPositionRestore()
  const location = useLocation()
  const navigationType = useNavigationType()
  const session = usePublicSession()
  const isHome = location.pathname === '/'
  const section = location.pathname.split('/')[1]
  const expandedNav = isHome || ['discover', 'season', 'rankings', 'pick'].includes(section)
  const inDirectory = section === 'discover' || section === 'pick'
  const prefetch = event => {
    const href=event.target.closest('a[href]')?.getAttribute('href')
    if(href?.startsWith('/')&&!href.startsWith('//'))prefetchPublicRoute(href.split(/[?#]/)[0])
  }

  useLayoutEffect(() => {
    const preview = new URLSearchParams(location.search).get('home_preview') === '1'
    const saved = !preview && location.pathname === '/' && (homePosition(location.key) || (location.state?.restoreHome ? lastHomePosition() : null))
    const hashTarget = !saved && location.pathname === '/' && location.hash === '#explore'
    if (!saved && !hashTarget) {
      if (navigationType !== 'POP' && !['/discover','/season','/rankings'].includes(location.pathname)) window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      return undefined
    }
    beginHomeRestore(location.key)
    let frame, done = false
    const finish = () => { done = true; endHomeRestore(location.key) }
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (done || document.querySelector(saved ? '[data-home-loading="true"]' : '.public-home-page[data-home-loading="true"]')) return
        if (hashTarget) document.getElementById('explore')?.scrollIntoView({ block: 'start', behavior: 'instant' })
        else {
          const anchor = saved.anchor && document.getElementById(saved.anchor)
          // The ticket lifts on hover. Its animated heading would shift the scroll position on every round trip.
          const ticket = anchor && anchor.id === 'home-journal-title' && anchor.closest('aside')
          const top = anchor && !ticket ? window.scrollY + anchor.getBoundingClientRect().top - saved.offset : saved.y
          window.scrollTo({ top, behavior: 'instant' })
          if (ticket) restoreTicket(ticket)
        }
        finish()
      })
    }
    const observer = new MutationObserver(check)
    observer.observe(document.getElementById('public-content'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-home-loading'] })
    const cancel = () => finish()
    window.addEventListener('wheel', cancel, { passive: true })
    window.addEventListener('touchstart', cancel, { passive: true })
    check()
    return () => { finish(); cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('wheel', cancel); window.removeEventListener('touchstart', cancel) }
  }, [location.key, location.pathname, location.hash, navigationType])

  useLayoutEffect(() => {
    if (location.pathname !== '/' || new URLSearchParams(location.search).get('home_preview') === '1') return undefined
    const previous = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    let frame
    const save = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => rememberHome(location.key)) }
    window.addEventListener('scroll', save, { passive: true })
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', save); window.history.scrollRestoration = previous }
  }, [location.key, location.pathname, location.search])

  return <PublicSessionContext.Provider value={session}>
    <div className="public-site-layout" onPointerOver={prefetch} onFocusCapture={prefetch} onClickCapture={event => {
      if (!isHome || new URLSearchParams(location.search).get('home_preview') === '1') return
      const link = event.target.closest('a')
      if (link) rememberHome(location.key, link.matches('.public-home-ticket-action .public-home-action')
        ? link.closest('aside')
        : link.closest('section[aria-labelledby]'))
    }}>
    <a className="public-site-skip" href="#public-content">跳到主要内容</a>
    <header className={expandedNav ? 'public-site-nav public-home-nav' : 'public-site-nav'}>
      <div className="public-site-nav__inner">
        <Link className="public-site-brand" to="/" aria-label="番剧汇总首页">
          <i className="fa-solid fa-book-open" aria-hidden="true" />
          <span>番剧汇总<small>个人手账 · 动画探索</small></span>
        </Link>
        <nav aria-label="网站导航">
          {!expandedNav && <Link to="/">首页</Link>}
          <Link to={EXPLORE_PATH} aria-current={inDirectory ? 'location' : undefined}>发现动画</Link>
          {expandedNav && <>
            <Link to="/season" aria-current={section === 'season' ? 'page' : undefined}>本季新番</Link>
            <Link to="/rankings" aria-current={section === 'rankings' ? 'page' : undefined}>榜单</Link>
          </>}
          <Link to="/universe" aria-current={location.pathname === '/universe' ? 'page' : undefined}>手账广场</Link>
          <Link className="public-site-journal-link" to="/dashboard">我的手账 <span aria-hidden="true">↗</span></Link>
        </nav>
      </div>
    </header>
    <div id="public-content"><Outlet /></div>
    <footer className="public-site-footer">
      <span>发现喜欢的动画，写进自己的手账。</span>
      <div><Link to={SHOWCASE_PATH}>站长的手账</Link><Link to="/featured">精选专栏</Link><SiteFeedbackLink/>
        <a href="https://github.com/XuanHuang174/Anime-Dashboard" target="_blank" rel="noopener noreferrer">项目与来源 ↗</a></div>
    </footer>
    </div>
  </PublicSessionContext.Provider>
}
