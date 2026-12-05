export const FEEDBACK_MODULES={general:'其他',home:'首页',catalog:'动画目录',season:'本季与放送',rankings:'榜单与数据',pick:'帮我选一部',journal:'私人手账',calendar:'日历订阅',featured:'精选专栏',universe:'番剧共创宇宙'}
export const FEEDBACK_CATEGORIES={issue:'页面或操作问题',data:'作品资料纠错',idea:'功能建议'}
export const FEEDBACK_STATUSES={open:'待处理',working:'处理中',resolved:'已处理',closed:'已关闭'}
export function feedbackModule(path){return path==='/'?'home':path.startsWith('/discover')?'catalog':path.startsWith('/season')?'season':path.startsWith('/rankings')?'rankings':path.startsWith('/pick')?'pick':path.startsWith('/dashboard')?'journal':path.startsWith('/featured')?'featured':path.startsWith('/universe')?'universe':'general'}
export function feedbackBody(form,viewport){
  if(!Object.hasOwn(FEEDBACK_MODULES,form.module)||!Object.hasOwn(FEEDBACK_CATEGORIES,form.category))throw Error('请选择反馈类型和相关模块。')
  const description=form.description.trim(),contact=form.contact.trim()
  if(description.length<5||description.length>2000||description.includes('\0'))throw Error('请填写 5 至 2000 字的问题描述。')
  if(contact&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)||contact.length>254))throw Error('联系方式请填写有效邮箱，或留空。')
  const id=form.bangumi_id
  if(id!==null&&(!Number.isSafeInteger(id)||id<1||id>2147483647))throw Error('关联作品 ID 不正确。')
  return{category:form.category,module:form.module,bangumi_id:id,description,contact,
    diagnostics:form.diagnostics?{module:form.module,version:'public-workspace.e3.v1',viewport:viewport.map(n=>Math.max(96,Math.min(10000,Math.round(n))))}:{}}
}
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s)
export function validateFeedbackReceipt(d,owner,guest){
  if(d?.version!=='site-feedback.e3.v1'||!uuid(d.receipt)||!Object.hasOwn(FEEDBACK_STATUSES,d.status)||(guest?d.owner_id!==null:owner!==`subject:${d.owner_id}`))throw Error('反馈回执或账号不一致。')
  return d
}
export function validateFeedbackList(d,owner,staff=false){
  if(d?.version!=='site-feedback.e3.v1'||d.staff!==staff||(!staff&&owner!==`subject:${d.owner_id}`)||!Number.isSafeInteger(d.count)||d.count<0||!Number.isInteger(d.page)||d.page<1||d.pages!==Math.max(1,Math.ceil(d.count/10))||!Array.isArray(d.results)||d.results.length>10)throw Error('反馈列表归属或格式不正确。')
  for(const r of d.results)if(!uuid(r.receipt)||!Object.hasOwn(FEEDBACK_STATUSES,r.status)||!Object.hasOwn(FEEDBACK_CATEGORIES,r.category)||!Object.hasOwn(FEEDBACK_MODULES,r.module)||typeof r.description!=='string'||r.description.length>2000||typeof r.public_reply!=='string'||r.public_reply.length>1000||!Number.isSafeInteger(r.revision)||r.revision<0||!Number.isFinite(Date.parse(r.created_at)))throw Error('反馈内容格式不正确。')
  return d
}
