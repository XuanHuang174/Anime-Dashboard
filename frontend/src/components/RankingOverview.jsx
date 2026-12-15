import './RankingOverview.css'
import WorkspaceDisclosure from './WorkspaceDisclosure.jsx'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { DiscoveryPoster } from '../pages/Discover.jsx'
import { DiscoveryJournalAction } from './DiscoveryJournal.jsx'
import { SCORE_LABELS } from '../utils/rankings.js'

export function SampleCoverage({ statistics: s }) {
  const counts = Object.fromEntries(s.scores.map(row=>[row.key,row.count]))
  return <WorkspaceDisclosure name="coverage" label="覆盖详情">
    <p>统计覆盖当前筛选范围内的全部公共样本。每部作品只计入一个评分区间，题材可以重复计数。</p>
    <p>无有效评分包括{Object.entries(SCORE_LABELS).map(([key,label]) =>
      label+' '+(counts[key] ?? 0).toLocaleString()+' 部').join('、')}。</p>
    <p>题材待补 {s.topics_unknown.toLocaleString()} · 年份待补 {s.year_unknown.toLocaleString()} · 地区待补 {s.region_unknown.toLocaleString()} · 关注资料待补 {s.collection_unknown.toLocaleString()}</p>
  </WorkspaceDisclosure>
}

function Summary({ statistics, eligible }) {
  const total = statistics?.sample_count
  const rated = statistics?.scores.reduce((n,row)=>Object.hasOwn(SCORE_LABELS,row.key)?n:n+row.count,0)
  return <div className="ranking-sample">
    <h3><b>{total?.toLocaleString()}</b>{eligible?'达标样本':'匹配样本'}</h3>
    <div><b>{rated?.toLocaleString()}</b>有效评分</div>
    <div><b>{statistics && (total-rated).toLocaleString()}</b>无有效评分</div>
  </div>
}

export function ChartConditions({selection, update}) {
  const { year, quarter, tag, score_band } = selection
  if (!year && !tag && !score_band) return null
  return <div className="workspace-active-conditions">
    {year && <span>{year} 年{quarter ? ` · ${quarter}月起` : ''}</span>}
    {tag && <span>{tag}</span>}
    {score_band && <span>{SCORE_LABELS[score_band] || `${score_band} 分`}</span>}
    <button type="button" disabled={!update} onClick={()=>update({year:'',quarter:'',tag:'',score_band:''})}>清除图表条件 ×</button>
  </div>
}

export function OverviewSkeleton({selection}) {
  return <div className="workspace-overview overview-placeholder" aria-hidden="true">
    <div className="overview-switch-placeholder"><i/><i/></div>
    {selection && <ChartConditions selection={selection}/>}
    <Summary/>
    <div className="workspace-overview-grid">
      <div className="workspace-chart">{Array.from({length:6},(_,i)=><i key={i}/>)}</div>
      <div>{[0,1,2,3].map(i=><div className="ranking-mini-row" key={i}><i/><i/><i/></div>)}</div>
    </div>
  </div>
}

function Representatives({ data, origin, onDrill }) {
  return <section className="ranking-representatives" aria-labelledby="ranking-representatives-title">
    <div className="workspace-representative-heading">
      <h3 id="ranking-representatives-title">当前范围的口碑代表</h3>
      <button type="button" onClick={()=>onDrill({})}>浏览全部 ↗</button>
    </div>
    <p className="workspace-chart-note">已到首播日期 · 至少 {data.representative_policy.minimum_votes} 人评分 · 按口碑排序</p>
    {data.results.length ? data.results.map(item=>{
      const link = {to:item.href, state:{discoveryReturn:origin}}
      return <article key={item.bangumi_id} className="ranking-mini-row" data-work-id={item.bangumi_id}>
        <Link className="ranking-mini-cover" {...link} aria-label={`查看${item.title}的作品资料`}><DiscoveryPoster item={item}/></Link>
        <div className="representative-copy">
          <span>{item.release || item.season || '首播日期待补'} · {item.type || '类型待补'}</span>
          <h4><Link {...link}>{item.title}</Link></h4>
          <div><strong title="Bangumi 原始评分">★ {item.score.toFixed(1)}</strong> {item.rating_count.toLocaleString()} 人评分</div>
        </div>
        <div className="representative-action" role="group" aria-label={`${item.title}的手账操作`}>
          <DiscoveryJournalAction item={item}/>
        </div>
      </article>
    }) : <p className="workspace-overview-empty">当前样本中暂无达到代表作品门槛的作品。</p>}
  </section>
}

export default function RankingOverview({data,origin,onDrill,chart,onChart,onReset}) {
  const s=data.statistics,[allTopics,setAllTopics]=useState(false)
  const tabs={score:'评分',topic:'题材',year:'年份',votes:'人数'}
  const scores=s.scores.filter(r=>/^\d+-\d+$/.test(r.key)),maximum=Math.max(1,...scores.map(r=>r.count))
  const topics=allTopics?s.topics:s.topics.slice(0,8)
  const years=s.years.slice(-12).reverse()
  const bars=(rows,label,select)=>{const max=Math.max(1,...rows.map(r=>r.count));return <div className="workspace-data-bars">{rows.map((row,i)=>select?<button key={i} type="button" disabled={!row.count} onClick={()=>select(row)} aria-label={`${label(row)}：${row.count} 部，查看作品`}><span>{label(row)}</span><i aria-hidden="true" style={{'--bar':`${100*row.count/max}%`}}/><b>{row.count.toLocaleString()}</b></button>:<div key={i}><span>{label(row)}</span><i aria-hidden="true" style={{'--bar':`${100*row.count/max}%`}}/><b>{row.count.toLocaleString()}</b></div>)}</div>}
  return <section className="workspace-overview" aria-label="完整样本概览">
    <Summary statistics={s} eligible={data.options.sample==='eligible'}/>
    {!s.sample_count ? <div className="workspace-overview-empty">
      <p>当前条件下没有匹配作品，试试放宽题材或年份。</p>
      <button type="button" onClick={onReset}>恢复默认条件</button>
    </div> : <div className="workspace-overview-grid"><section className="workspace-chart" aria-label="样本分布">
      <div className="workspace-chart-tabs" aria-label="分布维度">{Object.entries(tabs).map(([value,label])=><button type="button" key={value} aria-pressed={chart===value} onClick={()=>onChart(value)}>{label}</button>)}</div>
      {chart==='score'&&<><div className="workspace-score-chart" aria-label="来源评分分布">{scores.map(row=><button type="button" key={row.key} disabled={!row.count} aria-label={`${row.key} 分：${row.count} 部，查看作品`} onClick={()=>onDrill({score_band:row.key})}><i style={{height:`${100*row.count/maximum}%`}} aria-hidden="true"/><span>{row.key}</span><small>{row.count.toLocaleString()} 部</small></button>)}</div><div className="workspace-score-other">{s.scores.filter(r=>!/^\d+-\d+$/.test(r.key)).map(row=><button type="button" key={row.key} disabled={!row.count} onClick={()=>onDrill({score_band:row.key})}>{SCORE_LABELS[row.key]} {row.count.toLocaleString()}</button>)}</div><p className="workspace-chart-note">分数含左端、不含右端，最后一档包含 10 分。点击分布查看对应作品。</p></>}
      {chart==='topic'&&<>{bars(topics,r=>r.tag,r=>onDrill({tag:r.tag}))}<p className="workspace-chart-note">一部作品可有多个题材；分母为 {s.topic_denominator.toLocaleString()} 部。</p>{s.topics.length>8&&<button className="workspace-text-button" type="button" onClick={()=>setAllTopics(v=>!v)}>{allTopics?'收起题材':'查看全部题材'} {s.topics.length}</button>}</>}
      {chart==='year'&&<><label className="workspace-year-picker">选择首播年份<select aria-label="分布年份" value="" onChange={e=>{if(e.target.value)onDrill({year:e.target.value,quarter:''})}}><option value="">全部 {s.years.length} 个年份</option>{[...s.years].reverse().map(r=><option key={r.year} value={r.year}>{r.year} · {r.count} 部</option>)}</select></label>{bars(years,r=>String(r.year),r=>onDrill({year:r.year,quarter:''}))}<p className="workspace-chart-note">图中展示最近 12 个有记录的年份；下拉可选所有年份。年份待补 {s.year_unknown} 部。</p></>}
      {chart==='votes'&&<>{bars(s.rating_counts,r=>r.key==='unknown'?'人数待补':`${r.key} 人`)}<p className="workspace-chart-note">完整样本中的评分人数规模，不代表作品质量。</p></>}
    </section>
      <Representatives {...{data,origin,onDrill}}/>
    </div>}
  </section>
}
