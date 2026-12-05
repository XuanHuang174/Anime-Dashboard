export const ENTRY_STATES={plan:'想看',watching:'在看',completed:'看过',on_hold:'搁置'}
export function validateEntry(d,owner,identity){
  const r=d?.record,natural=n=>Number.isSafeInteger(n)&&n>=0
  if(d?.version!=='discovery-entry.e3.v1'||owner!==`subject:${d.owner_id}`||d.bangumi_id!==identity||typeof d.replayed!=='boolean'
    ||!(r===null||r&&natural(r.id)&&r.id>0&&Object.hasOwn(ENTRY_STATES,r.watch_status)&&natural(r.watched_eps)&&natural(r.total_eps)&&natural(r.watch_revision)&&Number.isFinite(Date.parse(r.updated_at))&&(r.personal_score===null||typeof r.personal_score==='string'&&Number.isFinite(Number(r.personal_score))&&Number(r.personal_score)>=0&&Number(r.personal_score)<=10)))throw Error('手账归属或状态格式不正确。')
  return d
}
export function entryCommand(data,form){
  if(!Object.hasOwn(ENTRY_STATES,form.status))throw Error('请选择观看状态。')
  const r=data.record,body={expected_record_id:r?.id||null,expected_revision:r?.watch_revision||0,expected_updated_at:r?.updated_at||'',watch_status:form.status}
  for(const [key,value]of [['watched_eps',form.watched],['total_eps',form.total]]){
    if(value==='')continue
    if(!/^\d{1,5}$/.test(value)||Number(value)>10000)throw Error('集数请填写 0 至 10000 的整数，未知可留空。')
    body[key]=Number(value)
  }
  const progress=body.watched_eps??r?.watched_eps??0,total=body.total_eps??r?.total_eps??0
  if(total&&progress>total)throw Error('已看集数不能超过已知总集数。')
  if(form.score==='')body.personal_score=null
  else{if(!/^(?:\d(?:\.\d)?|10(?:\.0)?)$/.test(form.score))throw Error('评分为 0 至 10，最多一位小数。');body.personal_score=form.score}
  return body
}
