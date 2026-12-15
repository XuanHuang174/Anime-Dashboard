import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { discoveryPosition, rememberDiscovery } from '../utils/discovery.js'
import { SCORE_LABELS } from '../utils/rankings.js'
import './RankingChart.css'

const dimensions = {
  score: ['评分', '评分区间'],
  topic: ['题材', '题材分布'],
  year: ['年份', '首播年份'],
  votes: ['人数', '评分人数']
}

function percentage(count, total) {
  if (!total) return '—'
  if (!count) return '0%'
  if (count === total) return '100%'
  const value = count * 100 / total
  if (value < 0.1) return '<0.1%'
  if (value > 99.9) return '>99.9%'
  return value.toFixed(1)+'%'
}

function DistributionRow({ row, total, maximum, onSelect }) {
  const { label, count, filter, id, other } = row
  const share = percentage(count,total)
  const interactive = filter && count > 0
  const Tag = interactive ? 'button' : 'div'
  const action = interactive ? {
    type:'button', onClick:()=>onSelect(filter,id), 'data-chart-key':id,
    'aria-label':`${label}${other?' ':'：'}${count} 部，占比 ${share}，查看作品`
  } : {}
  return <Tag className="distribution-row" data-other={other || undefined} {...action}>
    <span>{label}{interactive && <span className="distribution-open" aria-hidden="true">↗</span>}</span>
    <span className="distribution-track" aria-hidden="true">
      <i style={{width:count*100/maximum+'%', minWidth:count?1:0}}/>
    </span>
    <b>{count.toLocaleString()}</b>
    <span>{share}</span>
  </Tag>
}

export default function RankingChart({ statistics:s, chart, onChart, onDrill }) {
  const { key } = useLocation()
  const [expanded,setExpanded] = useState(()=>!!discoveryPosition(key)?.allTopics)
  const toggle = () => {
    rememberDiscovery(key,{...discoveryPosition(key),allTopics:!expanded})
    setExpanded(!expanded)
  }
  const years = [...s.years].reverse()
  const total = s.sample_count
  let rows, note
  switch (chart) {
    case 'topic':
      rows = (expanded?s.topics:s.topics.slice(0,8)).map(({tag,count})=>({
        id:'topic-'+tag, label:tag, count, filter:{tag}
      }))
      note = '一部作品可计入多个题材，占比之和可能超过 100%。题材待补 '+s.topics_unknown.toLocaleString()+' 部。'
      break
    case 'year':
      rows = years.slice(0,12).map(({year,count})=>({
        id:'year-'+year, label:String(year), count, filter:{year}
      }))
      note = '显示最近 12 个有记录的年份，可从上方选择其他年份。年份待补 '+s.year_unknown.toLocaleString()+' 部。'
      break
    case 'votes':
      rows = s.rating_counts.map(({key,count})=>({
        id:key, label:key==='unknown'?'人数待补':key.replace('-', '–')+' 人', count
      }))
      note = '按每部作品的评分人数分组。区间仅供比较，不参与筛选。'
      break
    default:
      rows = s.scores.map(({key,count})=>({
        id:'score-'+key, label:SCORE_LABELS[key] || key.replace('-', '–')+' 分',
        other:Object.hasOwn(SCORE_LABELS,key), count, filter:{score_band:key}
      }))
      note = '各档含下限、不含上限，最高档含 10 分。无有效评分的作品单独统计。'
  }
  const maximum = rows.reduce((max,r)=>Math.max(max,r.count),1)
  return <section className="workspace-chart" aria-label="样本分布">
    <div className="workspace-chart-tabs" role="group" aria-label="分布维度">
      {Object.entries(dimensions).map(([value,[label]])=>
        <button type="button" key={value} aria-pressed={chart===value}
          onClick={()=>{if(chart!==value)onChart(value)}}>{label}</button>)}
    </div>
    {chart==='year' && years.length>0 && <label className="workspace-year-picker">选择首播年份
      <select aria-label="分布年份" value="" data-chart-key="year-picker"
        onChange={e=>{if(e.target.value)onDrill({year:e.target.value},'year-picker')}}>
        <option value="">全部 {years.length} 个年份</option>
        {years.map(r=><option key={r.year} value={r.year}>{r.year} · {r.count.toLocaleString()} 部</option>)}
      </select>
    </label>}
    <div className="distribution-heading">
      <strong>{dimensions[chart][1]}</strong><span>作品数</span><span>占比</span>
    </div>
    <div key={chart} className={`workspace-data-bars${chart==='score'?' workspace-score-chart':''}`}>
      {rows.map(row=><DistributionRow key={row.id} {...{row,total,maximum}} onSelect={onDrill}/>)}
      {!rows.length && <p className="workspace-chart-note">暂无可统计的{dimensions[chart][0]}资料。</p>}
    </div>
    {chart==='topic' && s.topics.length>8 && <button type="button" className="distribution-toggle"
      aria-expanded={expanded} onClick={toggle}>{expanded?'收起题材':'查看全部题材'} {s.topics.length}</button>}
    <p className="workspace-chart-note">横条按本图最大值缩放，占比按 {total.toLocaleString()} 部样本计算。{note}</p>
  </section>
}
