import { useLayoutEffect, useRef, useState } from 'react'
import SearchableSelect from './SearchableSelect.jsx'
import { activeFilters, quarters, regions, releases } from '../utils/catalogFilters.js'
import './CatalogFilters.css'

export default function CatalogFilters({ open, values, defaults, options, onApply, onCancel }) {
  const panel = useRef(null)
  const [draft, setDraft] = useState(values)
  const upcoming = draft.release === 'upcoming'
  const effective = upcoming ? { ...draft, min_votes: '0' } : draft
  const count = activeFilters(effective, defaults).length

  useLayoutEffect(() => {
    const node = panel.current
    if (!open) return
    setDraft(values)
    const media = window.matchMedia('(max-width: 700px)')
    function present() {
      if (node.open) node.close()
      if (media.matches) node.showModal()
      else node.show()
    }
    present()
    media.addEventListener('change', present)
    return () => {
      media.removeEventListener('change', present)
      node.close()
    }
    // Snapshot committed filters only on opening. Parent closes on navigation.
  }, [open])

  const field = key => ({
    value: draft[key],
    onChange: event => setDraft({ ...draft, [key]: event.target.value }),
  })
  return <dialog id="discovery-filters" className="catalog-panel" ref={panel}
    aria-labelledby="catalog-panel-title"
    onCancel={event => { event.preventDefault(); onCancel() }}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        onCancel()
      }
    }}
    onClick={event => {
      if (event.target === panel.current && panel.current.matches(':modal')) onCancel()
    }}>
    <form onSubmit={event => { event.preventDefault(); onApply(effective) }}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.target.type === 'search') event.preventDefault()
      }}>
      <header>
        <h2 id="catalog-panel-title">更多筛选</h2>
        <button type="button" aria-label="关闭筛选" onClick={onCancel}>×</button>
      </header>
      <div className="discovery-filters">
        <div className="workspace-topic-field">
          <label htmlFor="discovery-topic">全部题材</label>
          {open && <SearchableSelect id="discovery-topic" label="全部题材" value={draft.tag}
            onChange={tag => setDraft({ ...draft, tag })} options={options.tags}
            allOption={{ value: '', label: '不限题材' }} searchPlaceholder="搜索题材" contained />}
        </div>
        <label>放送年份<input type="text" inputMode="numeric" pattern="[1-9][0-9]{3}" title="请输入四位年份"
          placeholder="例如 2026" {...field('year')} /></label>
        <label>放送季度<select {...field('quarter')}>
          <option value="">不限季度</option>
          {quarters.map((label, i) => <option key={label} value={i+1}>{label}</option>)}
        </select></label>
        <label>作品类型<select {...field('type')}>
          <option value="">全部类型</option>
          {options.types.map(type => <option key={type}>{type}</option>)}
        </select></label>
        <label>作品地区<select {...field('region')}>
          <option value="any">{regions.any}</option>
          {(options.regions || ['日本', '中国大陆', '美国', '法国', '英国', '韩国']).map(region => <option key={region}>{region}</option>)}
          <option value="unknown">{regions.unknown}</option>
        </select></label>
        <label>放送状态<select {...field('release')}>
          {Object.entries(releases).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>评分人数<select {...field('min_votes')} value={effective.min_votes} disabled={upcoming}>
          <option value="0">不限人数</option>
          {[100, 200, 500].map(n => <option key={n} value={n}>至少 {n} 人</option>)}
        </select></label>
      </div>
      <footer>
        <button type="button" onClick={() => setDraft(defaults)}>重置条件</button>
        <button type="button" onClick={onCancel}>取消</button>
        <button type="submit">应用筛选{count > 0 && ' · ' + count + ' 项'}</button>
      </footer>
    </form>
  </dialog>
}
