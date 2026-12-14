import { Link } from 'react-router-dom'

export default function SeasonHeader({ seasonTo, onWeek }) {
  const weekly = Boolean(seasonTo)
  return <header className="season-heading">
    <div className="workspace-title">
      <h1>本季与放送</h1>
      <Link to="/discover?scope=all">完整动画目录 ↗</Link>
    </div>
    <nav className="season-tabs" aria-label="浏览视图">
      {weekly
        ? <Link className="airing-season-link" to={seasonTo}>本季选片</Link>
        : <button type="button" aria-pressed="true" aria-current="page">本季选片</button>}
      <button type="button" aria-pressed={weekly} aria-current={weekly ? 'page' : undefined} onClick={onWeek}>本周放送</button>
    </nav>
  </header>
}
