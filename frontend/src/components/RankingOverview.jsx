import WorkspaceDisclosure from './WorkspaceDisclosure.jsx'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { DiscoveryPoster,DiscoveryRating } from '../pages/Discover.jsx'
import { DiscoveryJournalAction } from './DiscoveryJournal.jsx'
import { SCORE_LABELS } from '../utils/rankings.js'

export default function RankingOverview({data,origin,onDrill,chart,onChart}) {
  const s=data.statistics,[allTopics,setAllTopics]=useState(false)
  const tabs={score:'评分',topic:'题材',year:'年份',votes:'人数'}
  const scores=s.scores.filter(r=>/^\d+-\d+$/.test(r.key)),maximum=Math.max(1,...scores.map(r=>r.count))
  const topics=allTopics?s.topics:s.topics.slice(0,8)
  const years=s.years.slice(-12).reverse()
  const bars=(rows,label,select)=>{const max=Math.max(1,...rows.map(r=>r.count));return <div className="workspace-data-bars">{rows.map((row,i)=>select?<button key={i} type="button" disabled={!row.count} onClick={()=>select(row)} aria-label={`${label(row)}：${row.count} 部，查看作品`}><span>{label(row)}</span><i aria-hidden="true" style={{'--bar':`${100*row.count/max}%`}}/><b>{row.count.toLocaleString()}</b></button>:<div key={i}><span>{label(row)}</span><i aria-hidden="true" style={{'--bar':`${100*row.count/max}%`}}/><b>{row.count.toLocaleString()}</b></div>)}</div>}
  return <section className="workspace-overview" aria-label="完整样本概览">
    <div className="ranking-sample"><h3>{s.sample_count.toLocaleString()} 部 · 完整样本</h3><span>有评分 {s.rated_count.toLocaleString()} 部</span><span>题材待补 {s.topics_unknown.toLocaleString()} 部</span><WorkspaceDisclosure name="coverage" label="覆盖详情"><p>年份待补 {s.year_unknown} · 地区待补 {s.region_unknown} · 关注资料待补 {s.collection_unknown} · 评分待核对 {s.rating_unverified}</p><p>统计包括所选范围全部作品，题材允许重叠；不以代表作品或当前页作为分母。</p></WorkspaceDisclosure></div>
    <div className="workspace-overview-grid"><section className="workspace-chart" aria-label="样本分布">
      <div className="workspace-chart-tabs" aria-label="分布维度">{Object.entries(tabs).map(([value,label])=><button type="button" key={value} aria-pressed={chart===value} onClick={()=>onChart(value)}>{label}</button>)}</div>
      {chart==='score'&&<><div className="workspace-score-chart" aria-label="来源评分分布">{scores.map(row=><button type="button" key={row.key} disabled={!row.count} aria-label={`${row.key} 分：${row.count} 部，查看作品`} onClick={()=>onDrill({score_band:row.key})}><i style={{height:`${100*row.count/maximum}%`}} aria-hidden="true"/><span>{row.key}</span><small>{row.count.toLocaleString()} 部</small></button>)}</div><div className="workspace-score-other">{s.scores.filter(r=>!/^\d+-\d+$/.test(r.key)).map(row=><button type="button" key={row.key} disabled={!row.count} onClick={()=>onDrill({score_band:row.key})}>{SCORE_LABELS[row.key]} {row.count.toLocaleString()}</button>)}</div><p className="workspace-chart-note">分数含左端、不含右端，最后一档包含 10 分。点击分布查看对应作品。</p></>}
      {chart==='topic'&&<>{bars(topics,r=>r.tag,r=>onDrill({tag:r.tag}))}<p className="workspace-chart-note">一部作品可有多个题材；分母为 {s.topic_denominator.toLocaleString()} 部。</p>{s.topics.length>8&&<button className="workspace-text-button" type="button" onClick={()=>setAllTopics(v=>!v)}>{allTopics?'收起题材':'查看全部题材'} {s.topics.length}</button>}</>}
      {chart==='year'&&<><label className="workspace-year-picker">选择首播年份<select aria-label="分布年份" value="" onChange={e=>{if(e.target.value)onDrill({year:e.target.value,quarter:''})}}><option value="">全部 {s.years.length} 个年份</option>{[...s.years].reverse().map(r=><option key={r.year} value={r.year}>{r.year} · {r.count} 部</option>)}</select></label>{bars(years,r=>String(r.year),r=>onDrill({year:r.year,quarter:''}))}<p className="workspace-chart-note">图中展示最近 12 个有记录的年份；下拉可选所有年份。年份待补 {s.year_unknown} 部。</p></>}
      {chart==='votes'&&<>{bars(s.rating_counts,r=>r.key==='unknown'?'人数待补':`${r.key} 人`)}<p className="workspace-chart-note">完整样本中的评分人数规模，不代表作品质量。</p></>}
    </section><section className="ranking-representatives" aria-labelledby="ranking-representatives-title"><div className="workspace-representative-heading"><h3 id="ranking-representatives-title">当前范围的口碑代表</h3><button type="button" onClick={()=>onDrill({})}>浏览全部 →</button></div><p className="workspace-chart-note">已到首播日期、评分已核对且至少 100 人评分；按口碑权重排列。</p>
      {data.results.length?data.results.map(item=><article key={item.bangumi_id} className="ranking-mini-row" data-work-id={item.bangumi_id}><Link className="ranking-mini-cover" to={item.href} state={{discoveryReturn:origin}} aria-label={`查看${item.title}的作品资料`}><DiscoveryPoster item={item}/></Link><div><h4><Link to={item.href} state={{discoveryReturn:origin}}>{item.title}</Link></h4><span>{item.release||item.season} · {item.type}</span><DiscoveryRating item={item}/></div><DiscoveryJournalAction item={item}/></article>):<div className="workspace-overview-empty"><p>当前范围没有达到代表作品条件的条目。</p><button type="button" onClick={()=>onDrill({})}>浏览全部匹配作品</button></div>}
    </section></div>
  </section>
}
