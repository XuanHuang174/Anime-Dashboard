import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { DISCOVERY_QUICK_TAGS } from '../utils/discovery.js'
import SearchableSelect from './SearchableSelect.jsx'
import './SeasonControls.css'

export default function QuickPickControls({
  source, setSource, tag, setTag, type, setType, filters, mineAllowed, checking,
  loading, applied, changed, choose, optionsFailed, retryOptions
}) {
  const location = useLocation()
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [rules, setRules] = useState(false)
  const selectSource = value => {
    const locked = value === 'mine' && !mineAllowed
    setLoginPrompt(locked)
    if (!locked) setSource(value)
  }
  const restore = previous => {
    selectSource(previous?.source || 'public')
    setTag(previous?.conditions.tag || '')
    setType(previous?.conditions.type || '')
  }
  const quick = DISCOVERY_QUICK_TAGS.filter(t => !t || filters.tags.includes(t))
  return <>
    <header className="season-heading pick-heading">
      <div className="workspace-title">
        <h1>帮我选番剧</h1>
        <Link to="/discover">完整动画目录 ↗</Link>
      </div>
      <div className="season-tabs pick-sources" role="group" aria-label="从哪里挑">
        <button type="button" disabled={loading} aria-pressed={source==='public'} onClick={()=>selectSource('public')}>
          <i className="fa-solid fa-dice" aria-hidden="true"/>公共作品
        </button>
        <button type="button" disabled={loading || checking} aria-pressed={source==='mine'}
          onClick={()=>selectSource('mine')} {...(!mineAllowed && {'aria-expanded':loginPrompt})}>
          <i className={mineAllowed?'fa-solid fa-bookmark':'fa-solid fa-lock'} aria-hidden="true"/>我的想看
        </button>
      </div>
    </header>
    {loginPrompt && !mineAllowed && <div className="pick-prompt" role="status">
      <Link to="/login" state={{from:location}}>登录使用我的想看 ↗</Link>
      <button type="button" onClick={()=>selectSource('public')}>继续挑公共作品</button>
    </div>}
    <div className="pick-topics">
      <div className="season-topics" role="group" aria-label="快捷题材">
        {quick.map(t=><button type="button" key={t} disabled={loading}
          aria-pressed={tag===t} onClick={()=>setTag(t)}>{t || '全部'}</button>)}
      </div>
      <div className="workspace-topic-field" data-selected={!!tag}>
        <SearchableSelect id="pick-topic" label="选片题材" value={tag} onChange={setTag}
          options={filters.tags} allOption={{value:'',label:'不限题材'}} placeholder="更多题材"
          searchPlaceholder="搜索题材" emptyText="没有匹配题材" disabled={loading || !filters.tags.length}/>
      </div>
    </div>
    {optionsFailed && !filters.tags.length && <div className="pick-prompt" role="alert">
      题材暂时无法读取，仍可不限题材选片。
      <button type="button" onClick={retryOptions}>重试</button>
    </div>}
    <form className="pick-controls" aria-label="轻量选片条件" onSubmit={e=>{e.preventDefault();choose()}}>
      <select aria-label="作品形式" value={type} disabled={loading} onChange={e=>setType(e.target.value)}>
        <option value="">不限形式</option>{filters.types.map(v=><option key={v}>{v}</option>)}
      </select>
      <button type="button" disabled={loading} onClick={()=>restore(null)}>恢复默认</button>
      <button type="button" aria-expanded={rules} onClick={()=>setRules(!rules)}>选片规则 {rules?'▾':'▸'}</button>
      <button className="pick-primary" type="submit" disabled={loading || (source==='mine' && !mineAllowed)}>
        <i className="fa-solid fa-dice" aria-hidden="true"/>{loading?'正在挑选…':changed?'按新条件选':applied?'重新选一轮':'帮我选三部'}
      </button>
    </form>
    {rules && <div className="pick-rules">
      <p><b>公共作品</b>　从已到首播日期、至少 100 人评分且通过准入的日本动画中随机挑选。</p>
      <p><b>我的想看</b>　只从自己的想看记录中挑选。尚未确认形式的作品只在「不限形式」中出现。</p>
      <p>同一轮换组不重复，可回看最近 32 组。刷新、重新选一轮或凭据过期后，作品可能再次出现。</p>
      <p>「帮我定一部」只从当前组随机选，不会自动记入手账、改变偏好或安排观看。 <Link to="/recommendations">为我推荐 ↗</Link></p>
    </div>}
    {changed && <div className="pick-draft" role="status">
      <span>条件已修改，仍显示上次结果 · {[applied.source==='mine'?'我的想看':'公共作品',applied.conditions.tag,applied.conditions.type].filter(Boolean).join(' · ')}</span>
      <button type="button" onClick={()=>restore(applied)}>撤销修改</button>
    </div>}
  </>
}
