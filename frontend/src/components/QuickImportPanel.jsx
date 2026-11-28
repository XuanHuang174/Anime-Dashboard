import {useEffect,useRef,useState} from 'react'
import {ImportPager,ImportValue} from './ImportDifference.jsx'

export default function QuickImportPanel({state,engine,onDetailed}) {
  const [page,setPage]=useState(1),start=useRef(null),quick=state.quick
  useEffect(()=>setPage(1),[quick?.planId,quick?.revision])
  if(!quick)return <div className="import-impact"><p>快速导入只添加新作品，已有手账内容保持原样。</p><button type="button" disabled={!!state.busy||state.pending||state.quickRunning||!state.plan?.token} onClick={()=>engine.previewQuick()}>查看剩余新作品</button></div>
  const disabled=!!state.busy||state.quickRunning||!!state.pending,selected=quick.rows.length-quick.excluded.length
  const go=next=>{setPage(next);start.current?.scrollIntoView({block:'start'})}
  return <div className="import-quick">
    <div className="import-impact"><h3>快速导入摘要</h3><p>读取到 {state.plan.total} 部 · 可新增 {quick.rows.length} 部 · 本次选择 {selected} 部 · 本任务已处理 {state.plan.applied} 部</p><p>已有 {Object.entries(state.plan.counts).filter(([k])=>['changed','unchanged','conflict'].includes(k)).reduce((n,[,v])=>n+v,0)} 部保持原样 · 待确认匹配 {state.plan.counts.needs_review||0} 部 · 读取失败 {state.plan.counts.failed||0} 部</p><p>不覆盖已有评分、评价、标签、观看历程或计划。曾移除的作品需重新勾选，才会再次加入。</p><button type="button" disabled={disabled} onClick={onDetailed}>处理已有作品、待确认或失败项</button></div>
    <div ref={start} className="import-result-start"/>
    <ImportPager label="快速导入顶部分页" page={page} count={quick.rows.length} busy={disabled} onPage={go}/>
    <div className="import-results">{quick.rows.slice((page-1)*20,page*20).map(row=><article key={row.id} className={`import-item${quick.excluded.includes(row.id)?'':' is-selected'}`}>
      <label className="import-quick-choice"><input type="checkbox" checked={!quick.excluded.includes(row.id)} disabled={disabled} onChange={e=>engine.chooseQuick(row.id,e.target.checked)}/><span><strong>{row.source.values.chinese_title}</strong><small>{row.source.values.japanese_title}</small></span></label>
      <div className="import-quick-meta"><ImportValue field="watch_status" value={row.source.values.watch_status}/><span>{row.source.values.airing_period||'季度未记录'}</span><span>评分 {row.source.values.personal_score||'未记录'}</span></div>
      {row.comparison.reimport&&<p className="import-muted">曾移除的作品，勾选即确认重新加入。</p>}
    </article>)}</div>
    {!quick.rows.length&&<p className="import-empty">没有可直接新增的作品。可切换详细同步，处理已有作品或待确认项。</p>}
    <ImportPager label="快速导入底部分页" page={page} count={quick.rows.length} busy={disabled} onPage={go}/>
  </div>
}
