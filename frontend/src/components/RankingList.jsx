import { Link } from 'react-router-dom'
import { DiscoveryPoster, DiscoveryRating } from '../pages/Discover.jsx'
import { DiscoveryJournalAction } from './DiscoveryJournal.jsx'
import './RankingList.css'

function RankingEntry({ item, view, origin }) {
  const { rank, metric_status: status } = item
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
    <div className="rank-metrics">
      <DiscoveryRating item={item}/>
      {status.rating !== 'verified' && <span>{status.rating==='unverified'?'评分资料待核对':'评分资料缺失'}</span>}
      {(view==='follow' || view==='data') && <span className="ranking-interest">累计收藏状态总量 <strong>
        {item.collection_count===null?'待补':item.collection_count.toLocaleString()}</strong>
        {status.collection==='unverified' && ' · 待核对'}</span>}
    </div>
    <div className="ranking-actions">
      <DiscoveryJournalAction item={item} secondary compact/>
    </div>
  </article>
}

export default function RankingList({ items, view, origin }) {
  return <div className="ranking-list">
    {items.map(item=><RankingEntry key={item.bangumi_id} {...{item,view,origin}}/>)}
  </div>
}
