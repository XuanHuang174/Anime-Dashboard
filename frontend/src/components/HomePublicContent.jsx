import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import PersonalScore from './PersonalScore.jsx'
import usePublicHomeSection from '../hooks/usePublicHomeSection.js'
import PublicLoading from './PublicLoading.jsx'

function SectionState({ resource, empty }) {
  if (resource.status === 'loading') return <PublicLoading variant="home" label="正在读取公开记录" onRetry={resource.retry}/>
  if (resource.status === 'error') return <div className="public-home-section-state" role="status"><span>这一页暂时未能读取。</span><button type="button" onClick={resource.retry}>重新读取</button></div>
  return empty ? <p className="public-home-section-state">{empty}</p> : null
}

function HomePoster({ item }) {
  const [failed, setFailed] = useState(false)
  return <span className="public-home-preview-poster">{item.cover && !failed
    ? <img src={item.cover} alt="" loading="lazy" decoding="async" style={{ objectPosition: item.position || 'center' }} onError={() => setFailed(true)} />
    : <i className="fa-solid fa-book-open" aria-hidden="true" />}</span>
}

export function HomeSearch() {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const submit = event => {
    event.preventDefault()
    const search = query.trim()
    if (search) navigate(`/showcase?${new URLSearchParams({ search, page_size: '24' })}#showcasePaginationTop`)
  }
  return <form className="public-home-search" role="search" aria-label="搜索站长的公开记录" onSubmit={submit}>
    <div><label htmlFor="home-public-search">搜索站长已收录的番剧</label><p>仅搜索站长的公开手账。<Link to={`/discover?${new URLSearchParams({ q: query.trim() })}`}>在动画目录中查找 ↗</Link></p></div>
    <div className="public-home-search-input"><i className="fa-solid fa-magnifying-glass" aria-hidden="true" /><input id="home-public-search" value={query} onChange={event => setQuery(event.target.value)} maxLength={120} placeholder="输入中文名或日文名" type="search" /></div>
    <button type="submit" disabled={!query.trim()}>搜索公开记录</button>
  </form>
}

export function HomeSelection({ resource }) {
  const selection = resource.data?.selection
  return <section className="public-home-selection" aria-labelledby="home-selection-title" ref={resource.ref}>
    <div className="public-home-section-title"><h2 id="home-selection-title">站长选页</h2><p>沿着喜欢，翻到这一页</p></div>
    <SectionState resource={resource} empty={!selection ? '下一份选页还在整理，先去公开手账翻一翻吧。' : ''} />
    {resource.status === 'ready' && selection && <div className="public-home-pick">
      <div className="public-home-pick-copy"><div className="public-home-pick-meta"><span className="public-home-label">{selection.kind === 'theme' ? '主题选页' : '从公开手账翻到的一页'}</span><small>{selection.records.length} 部预览</small></div><h3>{selection.title}</h3><p>{selection.reason}</p>{selection.records[0]?.tags?.length > 0 && <div className="public-home-pick-tags">{selection.records[0].tags.slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}</div>}<Link to={selection.href}>{selection.kind === 'theme' ? '沿着这个主题翻一翻' : '阅读这部作品的记录'} <span aria-hidden="true">↗</span></Link></div>
      <div className="public-home-pick-books">{selection.records.map(item => <Link to={item.href} key={item.id} aria-label={`阅读${item.title}的公开记录`}><HomePoster item={item} /><span>{item.title}</span></Link>)}</div>
    </div>}
  </section>
}

export function HomeRecords({ selection, preferences }) {
  const resource = usePublicHomeSection('records', true)
  const selected = new Set(selection?.records.map(item => item.id) || [])
  const records = (resource.data?.results || []).filter(item => resource.data?.manual || !selected.has(item.id)).slice(0, 3)
  return <section className="public-home-section" aria-labelledby="home-records-title" ref={resource.ref} data-home-loading={resource.status === 'loading'} data-home-status={resource.status}>
    <div className="public-home-section-title"><h2 id="home-records-title">从站长的手账里挑几页</h2><Link to="/showcase">更多公开记录 ↗</Link></div>
    <SectionState resource={resource} empty={!records.length ? resource.data?.manual ? '首页记录正在重新编排，先去完整公开手账翻一翻吧。' : resource.data?.results?.length ? '这些公开记录已在选页中展示，完整手账里还有更多线索。' : '站长还没有公开收录作品，之后再来翻一翻吧。' : ''} />
    {resource.status === 'ready' && <div className="public-home-preview-grid">{records.map(item => <Link to={item.href} className="public-home-preview" key={item.id}>
      <HomePoster item={item} /><div><span className="public-home-preview-meta">{item.period || '日期待补充'} · {item.status}</span><h3>{item.title}</h3>{item.original && <p className="public-home-preview-original">{item.original}</p>}
        <div className="public-home-preview-score"><span>站长评分</span><PersonalScore score={item.score} preferences={preferences} stars={false} /></div>
        <p className="public-home-preview-excerpt">{item.excerpt || '这部作品已收录，观看感想还在酝酿。'}</p><span className="public-home-preview-more">阅读公开记录 ↗</span></div>
    </Link>)}</div>}
  </section>
}

export function HomeFeatured() {
  const resource = usePublicHomeSection('featured', true)
  const records = resource.data?.results || []
  return <section className="public-home-section" aria-labelledby="home-featured-title" ref={resource.ref} data-home-loading={resource.status === 'loading'} data-home-status={resource.status}>
    <div className="public-home-section-title"><h2 id="home-featured-title">不同的观看视角</h2><Link to="/featured">浏览精选专栏 ↗</Link></div>
    <SectionState resource={resource} empty={!records.length ? '还没有已收录的精选文章，欢迎先去手账广场看看。' : ''} />
    {resource.status === 'ready' && <div className="public-home-featured-grid">{records.map(item => <Link to={item.href} className="public-home-preview public-home-column-preview" key={item.id}>
      <HomePoster item={item} /><div><span className="public-home-label">精选专栏</span><h3>{item.title}</h3><p className="public-home-preview-excerpt">{item.excerpt || '翻开这份已收录的推荐，看看另一种观看视角。'}</p><span className="public-home-preview-more">阅读这份推荐 ↗</span></div>
    </Link>)}</div>}
  </section>
}
