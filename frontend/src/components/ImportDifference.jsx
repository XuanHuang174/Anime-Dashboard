import { FIELD_LABELS, KIND_LABELS, CHANGE_LABELS } from '../utils/importWorkspace.js'
import { WATCH_LABELS } from '../utils/watchHistory.js'
import { tagColorOptions } from '../utils/animeDisplay.js'

export function ImportValue({value,field}) {
  let text
  if(value===null||value===''||value===undefined)text='未记录／空值'
  else if(field==='watch_status')text=WATCH_LABELS[value]||String(value)
  else if(Array.isArray(value))text=value.length?value.join('、'):'无标签'
  else if(typeof value==='object')text=value.stored_image?'本地上传海报':value.rounds!==undefined?`${value.rounds} 轮 · ${value.events} 条事件`:value.state?`状态 ${({pending:'待观看',ongoing:'进行中',completed:'已完成',archived:'已归档'})[value.state]||value.state} · ${({first:'首次观看',continue:'继续观看',resume:'恢复观看',rewatch:'重看'})[value.purpose]||value.purpose}`:field==='tag_colors'?(Object.entries(value).map(([tag,color])=>`${tag}：${tagColorOptions.find(c=>c.value===color)?.label||color}`).join('；')||'无私人配色'):JSON.stringify(value)
  else text=String(value)
  return <span className="import-value">{text}</span>
}

export function ImportPager({page,count,busy,onPage}) {
  const total=Math.max(1,Math.ceil(count/20))
  return <nav className="import-pager" aria-label="导入差异分页"><button type="button" disabled={busy||page<=1} onClick={()=>onPage(page-1)}>上一页</button><span>第 {page} / {total} 页 · {count} 项</span><button type="button" disabled={busy||page>=total} onClick={()=>onPage(page+1)}>下一页</button></nav>
}

export function ImportKinds({counts,value,onChange,disabled,json=false}) {
  return <div className="import-kinds" role="group" aria-label="差异分类">{Object.entries(KIND_LABELS).filter(([key])=>json?!['failed','conflict'].includes(key):key!=='removed').map(([key,label])=><button key={key} type="button" aria-pressed={value===key} disabled={disabled} onClick={()=>onChange(key)}>{label} <span>{key==='all'?Object.values(counts).reduce((a,b)=>a+b,0):counts[key]||0}</span></button>)}</div>
}

export default function ImportDifference({row,choice,onChoice,disabled,onIdentity}) {
  const eligible=!row.applied&&!['failed','needs_review'].includes(row.kind), values=row.source?.values||{}, selected=!!choice
  const edit=patch=>onChoice({...choice,...patch})
  return <article className={`import-item${selected?' is-selected':''}`}>
    <div className="import-item-heading"><label>{eligible&&<input type="checkbox" checked={selected} disabled={disabled} onChange={event=>onChoice(event.target.checked?{action:row.kind==='new'?'create':'keep',fields:[],clear_fields:[]}:null)} aria-label={`选择${values.chinese_title||'此作品'}`}/>}<strong>{values.chinese_title||`来源第 ${row.position+1} 项`}</strong></label><span className="import-kind">{row.applied?'已应用':KIND_LABELS[row.kind]}</span></div>
    {values.japanese_title&&<p className="import-muted">{values.japanese_title}</p>}
    {row.comparison.reason&&<p>{row.comparison.reason}</p>}
    {row.kind==='needs_review'&&<button type="button" disabled={disabled} onClick={()=>onIdentity(row.record_id)}>前往核对标准作品</button>}
    {row.kind==='failed'&&<p className="import-muted">本项不能应用，可重新读取来源；其他已成功读取的作品仍可核对。</p>}
    {selected&&row.kind!=='new'&&<label className="import-strategy">本作处理方式<select value={choice.action} disabled={disabled} onChange={e=>edit({action:e.target.value,fields:[],clear_fields:[],conflict_fields:[]})}><option value="keep">保留本地并确认本次来源</option><option value="source">采用所选来源字段</option><option value="fill-empty">仅补齐所选空字段</option></select></label>}
    {row.comparison.first_review&&<p className="import-muted">首次核对，尚无双方确认基线。已有记录默认保留本地。</p>}
    {!!row.comparison.fields.length&&<details open={selected}><summary>字段对比 · {row.comparison.fields.filter(f=>f.changed).length} 项差异{row.kind==='new'?' · 新增采用完整来源':''}</summary>
      <div className="import-fields">{row.comparison.fields.map(f=>{
        const picked=choice?.fields?.includes(f.field), selectable=selected&&choice.action!=='keep'&&row.kind!=='new'
        return <div className={`import-field${f.changed?' is-changed':''}`} key={f.field}>
          <div className="import-field-label">{selectable&&<input type="checkbox" aria-label={`采用${FIELD_LABELS[f.field]}`} checked={picked} disabled={disabled} onChange={e=>edit({fields:e.target.checked?[...choice.fields,f.field]:choice.fields.filter(k=>k!==f.field),clear_fields:choice.clear_fields.filter(k=>k!==f.field),conflict_fields:(choice.conflict_fields||[]).filter(k=>k!==f.field)})}/>}<strong>{FIELD_LABELS[f.field]}</strong><small>{CHANGE_LABELS[f.change_type]||(!f.changed?'一致':'')}</small></div>
          <div><small>当前手账</small><ImportValue field={f.field} value={f.before}/></div><div><small>Bangumi 来源</small><ImportValue field={f.field} value={f.after}/></div>
          {f.change_type==='conflict'&&<div className="import-baseline"><div><small>上次确认的本地值</small><ImportValue field={f.field} value={f.baseline_local}/></div><div><small>上次确认的来源值</small><ImportValue field={f.field} value={f.baseline_source}/></div></div>}
          {picked&&f.change_type==='conflict'&&<label className="import-clear"><input type="checkbox" disabled={disabled} checked={choice.conflict_fields?.includes(f.field)||false} onChange={e=>edit({conflict_fields:e.target.checked?[...(choice.conflict_fields||[]),f.field]:(choice.conflict_fields||[]).filter(k=>k!==f.field)})}/>已核对双方修改，确认采用来源的{FIELD_LABELS[f.field]}</label>}
          {picked&&choice.action==='source'&&f.source_empty&&<label className="import-clear"><input type="checkbox" disabled={disabled} checked={choice.clear_fields.includes(f.field)} onChange={e=>edit({clear_fields:e.target.checked?[...choice.clear_fields,f.field]:choice.clear_fields.filter(k=>k!==f.field)})}/>确认清空本地的{FIELD_LABELS[f.field]}</label>}
        </div>
      })}</div>
    </details>}
  </article>
}
