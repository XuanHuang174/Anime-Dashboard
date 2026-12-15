import { Link } from 'react-router-dom'
import { DiscoveryPoster, DiscoveryRating } from '../pages/Discover.jsx'
import { DiscoveryJournalAction } from './DiscoveryJournal.jsx'
import './RankingList.css'

function RankingMetrics({ item, view }) {
  const { score, rating_count: votes, collection_count: count, metric_status: status } = item
  if (view === 'data') {
    return <div className="rank-metrics">
      <DiscoveryRating item={item}/>
      {status.rating !== 'verified' && <span>{status.rating==='unverified'?'评分资料待核对':'评分资料缺失'}</span>}
      <span className="ranking-interest">累计收藏状态总量 <strong>
        {count===null?'待补':count.toLocaleString()}</strong>
        {status.collection==='unverified' && ' · 待核对'}</span>
    </div>
  }
  const follow = view === 'follow'
  const rating = status.rating === 'unverified' ? '评分待核对' : status.rating === 'missing' ?
    '评分资料缺失' : score ? score.toFixed(1) : '暂无评分'
  const sample = votes == null ? '' : votes.toLocaleString()+' 人评分'+(votes < 100 && score ? ' · 样本较少' : '')
  return <div className="rank-metrics" data-board={view}>
    {follow && <div className="ranking-interest">
      <strong aria-label={`累计收藏状态总量 ${count?.toLocaleString() ?? '待补'}`}>
        <span aria-hidden="true">♥ </span>{count?.toLocaleString() ?? '待补'}
      </strong>
      <span>累计收藏</span>
    </div>}
    <div className="rank-rating">
      <span title="Bangumi 原始评分" aria-label={`Bangumi 原始评分 ${rating}`}>
        {score > 0 && <span aria-hidden="true">★ </span>}{rating}
      </span>
      {sample && <span>{sample}</span>}
    </div>
  </div>
}

function RankingEntry({ item, view, origin }) {
  const { rank } = item
  // Private filters retain public positions, including gaps in the first three.
  const featured = rank !== null && rank <= 3
  const link = { to: item.href, state: { discoveryReturn: origin } }
  const ordinal = rank !== null && <span className="ranking-ordinal" aria-label={`当前范围第 ${rank} 名`}>
    {rank === 1 && <i className="fa-solid fa-trophy" aria-hidden="true"/>}{String(rank).padStart(2,'0')}
  </span>
  return <article className={`ranking-row ${featured?'rank-feature':'rank-line'}`}
    data-rank={rank} data-work-id={item.bangumi_id}>
    {!featured && ordinal}
    <Link className="ranking-cover" {...link} aria-label={`查看${item.title}的作品资料`}>
      <DiscoveryPoster item={item}/>
    </Link>
    {featured && ordinal}
    <div className="ranking-copy">
      <span>{item.release || item.season || '首播日期待补'} · {item.type || '类型待补'}</span>
      <h3><Link {...link} title={item.title}>{item.title}</Link></h3>
      <p>{item.tags.slice(0,4).join(' / ') || '题材待补'}</p>
    </div>
    <RankingMetrics item={item} view={view}/>
    <div className="ranking-actions" role="group" aria-label={`${item.title}的手账操作`}>
      <DiscoveryJournalAction item={item} secondary compact/>
    </div>
  </article>
}

export function RankingSkeleton({ featured, unranked }) {
  return <div className="ranking-list rank-skeleton" aria-hidden="true">
    {Array.from({length: 8}, (_, i) => {
      const card = featured && i < 3
      return <div key={i} className={`rank-placeholder ${card?'rank-feature':'rank-line'}`}>
        {!unranked && <i className="ranking-ordinal"/>}
        <i className="ranking-cover"/>
        <div className="ranking-copy"><i/><i/><i/></div>
        <div className="rank-metrics"><i/><i/></div>
        <div className="ranking-actions"><i/><i/></div>
      </div>
    })}
  </div>
}

export function RankingPagination({ page, pages, turn }) {
  if (pages <= 1) return null
  const start = Math.max(1, Math.min(page-2, pages-4))
  return <nav className="ranking-pagination" aria-label="榜单分页">
    <button type="button" aria-label="← 上一页" disabled={page===1} onClick={()=>turn(page-1)}>←<span> 上一页</span></button>
    {Array.from({length:Math.min(5,pages)}, (_,i)=>start+i).map(n=>
      <button type="button" key={n} aria-label={`第 ${n} 页`} aria-current={n===page?'page':undefined}
        onClick={()=>{if(n!==page)turn(n)}}>{n}</button>)}
    <button type="button" aria-label="下一页 →" disabled={page===pages} onClick={()=>turn(page+1)}><span>下一页 </span>→</button>
    {pages>5 && <form key={page} onSubmit={e=>{
      e.preventDefault()
      const value=e.currentTarget.elements.page.valueAsNumber
      if(value!==page)turn(value)
    }}>
      <input name="page" type="number" inputMode="numeric" min="1" max={pages} required defaultValue={page} aria-label="跳转页码"/>
      <span>/ {pages}</span><button type="submit">跳转</button>
    </form>}
  </nav>
}

export default function RankingList({ items, view, origin }) {
  return <div className="ranking-list">
    {items.map(item=><RankingEntry key={item.bangumi_id} {...{item,view,origin}}/>)}
  </div>
}
