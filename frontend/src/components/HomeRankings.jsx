import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import HomeBoardSkeleton from './HomeBoardSkeleton.jsx'
import api from '../api/api.js'
import { rankingOptions, rankingQuery, validateRankings, RANKING_VIEWS, rankingTime } from '../utils/rankings.js'

const boards = {
  merit: '按人数平滑排序，展示原分',
  score: '按原分排序，至少 100 人评分',
  follow: '按累计收藏状态总量排序',
}
const selections = new Map()
const count = new Intl.NumberFormat('zh-CN')

function RankList({ board, origin }) {
  const [result, setResult] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { options } = rankingOptions(new URLSearchParams({ view: board }))
    api.get('rankings/?' + rankingQuery(options), {
      signal: controller.signal, optionalAuth: true, connectionRetry: false,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setResult(validateRankings(data, 'list', options))
    }).catch(() => {
      if (!controller.signal.aborted) setResult(false)
    })
    return () => controller.abort()
  }, [board, attempt])

  if (result === null) return <HomeBoardSkeleton ranking label={`正在读取${RANKING_VIEWS[board]}`} />
  if (!result) return <p>榜单暂时无法读取。<button type="button" onClick={() => {
    setResult(null)
    retry(n => n + 1)
  }}>重试</button></p>
  if (!result.results.length) return <p>本期暂无符合条件的作品。</p>
  return <>
    <div className="hb-list">{result.results.slice(0, 3).map(item =>
      <Link key={item.bangumi_id} to={item.href} state={{ discoveryReturn: origin }}>
        <b>{String(item.rank).padStart(2, '0')}</b>
        <span><strong title={item.title}>{item.title}</strong>
          <small>{board === 'follow'
            ? item.collection_count == null ? '收藏数据待核对' : '累计收藏状态 · ' + count.format(item.collection_count)
            : item.score == null || item.rating_count == null ? '评分数据待核对'
              : item.score.toFixed(1) + ' 分 · ' + count.format(item.rating_count) + ' 人评分'}</small>
        </span><i aria-hidden="true">↗</i>
      </Link>)}</div>
    <p className="hr-source">日本动画 · {boards[board]} · <span>归档于 {rankingTime(result.source.archive_at).slice(0, 10)}</span></p>
  </>
}

export default function HomeRankings() {
  const { key, search } = useLocation()
  const [board, setBoard] = useState(() => selections.get(key) || 'merit')
  function select(value) {
    selections.set(key, value)
    if (selections.size > 12) selections.delete(selections.keys().next().value)
    setBoard(value)
  }
  return <section className="public-home-section home-board home-ranks" aria-labelledby="home-rankings-title">
    <div className="hb-head">
      <h2 id="home-rankings-title"><i className="fa-solid fa-trophy" aria-hidden="true" /> 动画榜单</h2>
      <div role="group" aria-label="选择动画榜单">{Object.keys(boards).map(value =>
        <button type="button" key={value} aria-pressed={board === value} onClick={() => select(value)}>
          {RANKING_VIEWS[value].slice(0, -1)}
        </button>)}</div>
    </div>
    <div className="hb-body" aria-live="polite">
      <RankList key={board} board={board} origin={{ pathname: '/', search, key, index: window.history.state?.idx }} />
    </div>
    <div className="hb-foot">
      <Link to="/rankings?view=data">探索作品数据 ↗</Link>
      <Link to={'/rankings?view=' + board}>完整{RANKING_VIEWS[board]} ↗</Link>
    </div>
  </section>
}
