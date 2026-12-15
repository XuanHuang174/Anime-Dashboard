import { useRef, useState } from 'react'
import { DISCOVERY_QUICK_TAGS } from '../utils/discovery.js'
import { RANKING_SCOPES, RANKING_VIEWS } from '../utils/rankings.js'
import SearchableSelect from './SearchableSelect.jsx'
import useCatalogPanel from './useCatalogPanel.js'
import './CatalogFilters.css'
import './SeasonControls.css'
import './RankingControls.css'

const quarters = { '': '不限季度', 1: '冬季', 4: '春季', 7: '夏季', 10: '秋季' }
const votes = { 100: '≥ 100 人评分', 500: '≥ 500 人评分', 1000: '≥ 1,000 人评分', 5000: '≥ 5,000 人评分' }
const samples = { all: '全部公共样本', eligible: '符合榜单条件' }
const release = { released: '已到首播日期', all: '不限首播状态' }
const sorts = { merit: '口碑优先', popular: '累计收藏量', newest: '首播新到旧', oldest: '首播旧到新' }
const boards = { merit: RANKING_VIEWS.merit, score: RANKING_VIEWS.score, follow: RANKING_VIEWS.follow }

function Choice({ label, value, choices, change, disabled }) {
  return <select aria-label={label} value={value} disabled={disabled} onChange={e => change(e.target.value)}>
    {Object.entries(choices).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select>
}

function FilterPanel({ options, regions, tags, close, update, isData }) {
  const panel = useCatalogPanel()
  const [draft, setDraft] = useState(options)
  const set = changes => setDraft(prev => ({ ...prev, ...changes }))
  const field = (label, key, choices, disabled) => <label>{label}
    <Choice {...{label, choices, disabled}} value={draft[key]} change={value => set({[key]:value})}/>
  </label>
  const apply = e => {
    e.preventDefault()
    const changes = Object.fromEntries(Object.entries(draft).filter(([key,value]) => value !== options[key]))
    if (changes.board) changes.min_votes = draft.min_votes
    close()
    if (Object.keys(changes).length) update(changes)
  }
  return <dialog ref={panel} className="catalog-panel" id="rank-panel" aria-labelledby="rank-filter-title"
    onCancel={close} onClick={e => { if (e.target === panel.current) close() }}
    onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close() } }}>
    <form onSubmit={apply}>
      <header><h2 id="rank-filter-title">{isData?'筛选公共样本':'筛选榜单作品'}</h2>
        <button type="button" aria-label="关闭筛选" onClick={close}>×</button></header>
      <div className="season-fields rank-fields">
        <div className="workspace-topic-field"><label htmlFor="rankings-topic">题材</label>
          <SearchableSelect id="rankings-topic" label="题材" value={draft.tag} onChange={tag=>set({tag})}
            options={tags} allOption={{value:'',label:'不限题材'}} searchPlaceholder="搜索题材" contained/>
        </div>
        {field('地区','region',regions)}
        {field('作品类型','type',{'':'不限类型',TV:'TV',WEB:'WEB',OVA:'OVA',剧场版:'剧场版'})}
        <label>首播年份<input type="text" inputMode="numeric" pattern="[1-9][0-9]{3}" maxLength={4}
          placeholder="不限年份" value={draft.year} onChange={e=>set({year:e.target.value,...(!e.target.value && {quarter:''})})}/></label>
        {field('首播季度','quarter',quarters,!draft.year)}
        {isData && field('统计样本','sample',samples)}
        {isData && field('首播范围','release',release)}
        {isData && draft.sample==='eligible' && <label>榜单条件参照
          <Choice label="榜单条件参照" value={draft.board} choices={boards}
            change={board=>set({board,min_votes:board==='follow'?0:100})}/>
        </label>}
        {draft.sample==='eligible' && draft.board!=='follow' && <label>评分人数
          <Choice label="评分人数" value={draft.min_votes} choices={votes} change={v=>set({min_votes:Number(v)})}/>
        </label>}
      </div>
      <footer>
        <button type="button" onClick={()=>set({tag:'',type:'',region:'日本',year:'',quarter:'',
          min_votes:!isData && draft.board==='follow'?0:100,...(isData && {board:'merit',sample:'all',release:'released'})})}>重置条件</button>
        <button type="button" onClick={close}>取消</button>
        <button type="submit">应用筛选</button>
      </footer>
    </form>
  </dialog>
}

export default function RankingControls({ view, mode, mine, options, filters, update, reset }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef(null)
  const close = () => { setOpen(false); trigger.current?.focus({preventScroll:true}) }
  const isData = view==='data'
  const { tag, year, quarter, type, board, sample } = options
  const regions = Object.fromEntries([...new Set(['日本',...(filters?.regions || ['any','unknown']),options.region])]
    .map(r=>[r,r==='any'?'不限地区':r==='unknown'?'地区待补':r]))
  const firstYear = new Date().getFullYear()+1
  const years = Array.from({length:firstYear-1899},(_,i)=>String(firstYear-i))
  if (year && !years.includes(year)) years.unshift(year)
  return <section className="rankings-controls rank-filter" aria-label="榜单筛选条件">
    <div className="season-topics" role="group" aria-label="快捷题材">
      {DISCOVERY_QUICK_TAGS.map(t=><button key={t} type="button" aria-pressed={tag===t}
        onClick={()=>{if(tag!==t)update({tag:t})}}>{t||'全部'}</button>)}
      <button className="season-more" type="button" ref={trigger} aria-expanded={open}
        aria-controls={open?'rank-panel':undefined} onClick={()=>setOpen(!open)}>更多筛选 {open?'−':'＋'}</button>
    </div>
    {open && <FilterPanel {...{options,regions,close,update,isData}} tags={filters?.tags || (tag?[tag]:[])}/>}
    <div className="rank-tools">
      <Choice label="地区" choices={regions} value={options.region} change={region=>update({region})}/>
      <select aria-label="首播年份" value={year} onChange={e=>update({year:e.target.value})}>
        <option value="">不限年份</option>{years.map(y=><option key={y} value={y}>{y} 年</option>)}
      </select>
      {isData ? <Choice label="统计样本" choices={samples} value={sample} change={sample=>update({sample})}/>
        : <Choice label="私人观看范围" choices={RANKING_SCOPES} value={mine} change={mine=>update({mine})}/>}
      {isData && sample==='eligible' && <Choice label="榜单条件参照" choices={boards} value={board} change={board=>update({board})}/>}
      {sample==='eligible' && board!=='follow' && <Choice label="评分人数" choices={votes} value={options.min_votes} change={min_votes=>update({min_votes})}/>}
      {isData && mode==='works' && <Choice label="数据作品排序" choices={sorts} value={options.sort} change={sort=>update({sort})}/>}
      <button type="button" className="rank-reset" onClick={reset}>恢复默认</button>
      {Object.entries({tag,type,quarter:quarter && quarters[quarter]}).map(([key,text])=>
        text && <button className="rank-chip" type="button" key={key} onClick={()=>update({[key]:''})}>{text} ×</button>)}
      {isData && options.release==='all' && <button className="rank-chip" type="button" onClick={()=>update({release:'released'})}>不限首播状态 ×</button>}
    </div>
  </section>
}
