import { useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { DISCOVERY_QUICK_TAGS } from '../utils/discovery.js'
import { adjacentSeason, currentSeason, JOURNAL_SCOPES, observedTime, SEASON_NAMES } from '../utils/season.js'
import SearchableSelect from './SearchableSelect.jsx'
import WorkspaceDisclosure from './WorkspaceDisclosure.jsx'
import './CatalogFilters.css'
import './SeasonControls.css'

function FilterPanel({ opts, tags, close, update }) {
  const panel = useRef(null)
  const [tag, setTag] = useState(opts.tag)
  const [type, setType] = useState(opts.type)
  useLayoutEffect(() => {
    const node = panel.current
    const media = matchMedia('(max-width: 700px)')
    const show = () => {
      if (node.open) node.close()
      if (media.matches) node.showModal()
      else node.show()
    }
    show()
    media.addEventListener('change', show)
    return () => {
      media.removeEventListener('change', show)
      node.close()
    }
  }, [])
  return <dialog className="catalog-panel season-panel" ref={panel} id="season-panel" aria-labelledby="season-panel-title"
    onCancel={close} onKeyDown={e => {
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close() }
    }} onClick={e => { if (e.target === panel.current) close() }}>
    <form onSubmit={e => { e.preventDefault(); close(); if (tag !== opts.tag || type !== opts.type) update({tag,type}) }}>
      <header><h2 id="season-panel-title">筛选本季作品</h2><button type="button" aria-label="关闭筛选" onClick={close}>×</button></header>
      <div className="season-fields">
        <div className="workspace-topic-field"><label htmlFor="season-topic">题材</label>
          <SearchableSelect id="season-topic" label="题材" value={tag} onChange={setTag} options={tags}
            allOption={{value:'',label:'不限题材'}} searchPlaceholder="搜索题材" contained />
        </div>
        <label>作品类型<select value={type} onChange={e=>setType(e.target.value)}>
          <option value="">TV / WEB</option>
          {['TV','WEB','OVA','剧场版'].map(t=><option key={t}>{t}</option>)}
        </select></label>
      </div>
      <footer>
        <button type="button" onClick={()=>{setTag('');setType('')}}>清空条件</button>
        <button type="button" onClick={close}>取消</button>
        <button type="submit">应用筛选</button>
      </footer>
    </form>
  </dialog>
}

export default function SeasonControls({ opts, mine, tags, update, reset, layout, setLayout }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef(null)
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll:true }) }
  const {year, quarter} = opts
  const today = currentSeason()
  const previous = adjacentSeason(year,quarter,-1), next = adjacentSeason(year,quarter,1)
  const current = year === today.year && quarter === today.quarter
  return <section className="season-controls season-index" aria-label="本季浏览条件">
    <div className="season-index-row">
      <div className="season-year">
        <button type="button" aria-label="上一季度" disabled={!previous} onClick={()=>update(previous)}>←</button>
        <input aria-label="选片年份" type="number" min="1000" max="9999" key={year} defaultValue={year}
          onBlur={e=>{
            const value = Number(e.target.value)
            if (Number.isInteger(value) && value>=1000 && value<=9999 && value!==year) update({year:value})
            else e.target.value=year
          }} onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}/>
        <button type="button" aria-label="下一季度" disabled={!next} onClick={()=>update(next)}>→</button>
      </div>
      <div className="season-quarters" role="group" aria-label="选片季度">
        {Object.entries(SEASON_NAMES).map(([month,name])=><button type="button" key={month}
          aria-current={year===today.year && Number(month)===today.quarter?'date':undefined}
          aria-pressed={quarter===Number(month)} onClick={()=>{if(quarter!==Number(month))update({year,quarter:month})}}>
          {name}<small>{month}月起</small></button>)}
      </div>
      {!current && <button type="button" className="season-text" onClick={()=>update({year:today.year,quarter:today.quarter})}>回到当季</button>}
    </div>
    <div className="season-topics">
      {DISCOVERY_QUICK_TAGS.map(tag=><button type="button" key={tag} aria-pressed={opts.tag===tag}
        onClick={()=>{if(opts.tag!==tag)update({tag})}}>{tag||'全部'}</button>)}
      <button type="button" className="season-more" ref={trigger} aria-expanded={open} aria-controls={open?'season-panel':undefined}
        onClick={()=>setOpen(!open)}>更多筛选 {open?'−':'＋'}</button>
    </div>
    {open && <FilterPanel {...{opts,tags,close,update}} />}
    <div className="season-index-row season-options">
      <select aria-label="私人观看范围" value={mine} onChange={e=>update({mine:e.target.value})}>
        {Object.entries(JOURNAL_SCOPES).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
      <select aria-label="排序" value={opts.sort} onChange={e=>update({sort:e.target.value})}>
        <option value="release">开播时间</option><option value="popular">来源关注人数</option>
      </select>
      <button type="button" className="season-text" onClick={reset} aria-label="恢复默认" title="恢复默认"><i className="fa-solid fa-rotate-left" aria-hidden="true"/><span>恢复默认</span></button>
      {['tag','type'].map(key=>opts[key]&&<button type="button" className="season-chip" key={key}
        onClick={()=>update({[key]:''})}>{opts[key]} ×</button>)}
      <div className="season-layout" role="group" aria-label="选片视图">
        <button type="button" aria-pressed={layout==='cards'} aria-label="横卡" title="横卡" onClick={()=>setLayout('cards')}>
          <i aria-hidden="true" className="fa-solid fa-list"/> 横卡
        </button>
        <button type="button" aria-pressed={layout==='posters'} aria-label="海报" title="海报" onClick={()=>setLayout('posters')}>
          <i aria-hidden="true" className="fa-solid fa-table-cells-large"/> 海报
        </button>
      </div>
    </div>
  </section>
}

export function SeasonSources({ data, now }) {
  const {calendar, airing} = data
  const source = (name, info, expired) => {
    const missing = info.status === 'missing' || !info.observed_at
    const stale = info.status === 'stale' || Boolean(expired)
    return <span className="season-check" data-warning={missing||stale}>
      <b>{name}</b> {missing?'暂无来源':(stale?'来源较旧 · ':'')+observedTime(info.observed_at)}
    </span>
  }
  return <div className="season-checks">
    {source('星期表', calendar)}
    {airing && source('分集排程',airing,now-Date.parse(airing.observed_at)>86400000)}
    <span>日本电视排程 · 北京时间</span>
    <WorkspaceDisclosure label="来源说明">
      <p>核对时间均为北京时间。<a href={calendar.source_url} target="_blank" rel="noopener noreferrer">Bangumi 星期表 ↗</a> 仅作星期参考，不推算分集时刻。</p>
      <p>分集时间来自日本电视排程，不代表平台上线或本集已经更新。<Link to="/season?view=week">完整放送日程 ↗</Link></p>
      <p>仅展示已收录且首播季度明确的作品，不设评分人数门槛。私人范围只匹配本人已核对身份的记录。</p>
    </WorkspaceDisclosure>
  </div>
}
