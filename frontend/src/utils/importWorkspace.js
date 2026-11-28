export const CONTRACT = 'journal.import-plan.v1'
export const FIELD_LABELS = { chinese_title:'中文名称', japanese_title:'日文名称', airing_period:'放送季度', studio:'制作公司', episodes:'话数情况', description:'剧情简介', poster_url:'海报地址', bangumi_url:'Bangumi 链接', base_tags:'题材标签', personal_score:'个人评分', watch_status:'观看状态', watched_eps:'已看集数', total_eps:'总集数', review:'个人评价', custom_tags:'自定义标签', tag_colors:'标签配色', baike_url:'百科链接', watch_history:'观看历程', watch_plan:'观看计划' }
export const KIND_LABELS = {all:'全部',new:'新增',changed:'有差异',unchanged:'无变化',needs_review:'需核对身份',failed:'读取失败',removed:'将移除'}
const kinds = ['new','changed','unchanged','needs_review','failed']
const natural = n => Number.isSafeInteger(n) && n >= 0
export const uuid = n => typeof n === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(n)
const hash = n => typeof n === 'string' && /^[a-f\d]{64}$/.test(n)
const countsValid = (counts, allowed) => counts && typeof counts === 'object' && !Array.isArray(counts) && Object.entries(counts).every(([k,n])=>allowed.includes(k)&&natural(n))
const sum = counts => Object.values(counts).reduce((a,b)=>a+b,0)
export function validPlan(p) {
  return Boolean(p?.contract_version===CONTRACT && p.source==='bangumi' && uuid(p.id) && typeof p.uid==='string'
    && ['reading','ready','invalid'].includes(p.status) && natural(p.total) && p.total<=10000 && natural(p.cursor) && p.cursor<=p.total
    && (p.status!=='ready'||p.cursor===p.total) && natural(p.revision) && natural(p.applied) && p.applied<=p.cursor
    && countsValid(p.counts,kinds) && sum(p.counts)===p.cursor && Number.isFinite(Date.parse(p.expires_at))
    && (p.token===null||typeof p.token==='string'&&p.token.length>0))
}
export function validPage(data,{id,page=1,kind='all'}={}) {
  return validPlan(data) && (!id||data.id===id) && data.page===page && data.page_size===20 && natural(data.count)
    && data.count===(kind==='all'?data.cursor:(data.counts[kind]||0)) && Array.isArray(data.items)
    && data.items.length===Math.min(20,Math.max(0,data.count-(page-1)*20))
    && new Set(data.items.map(row=>row.id)).size===data.items.length
    && data.items.every(row=>uuid(row.id)&&kinds.includes(row.kind)&&(kind==='all'||row.kind===kind)&&typeof row.applied==='boolean'
      && natural(row.position)&&row.position<data.cursor&&row.comparison&&Array.isArray(row.comparison.fields)
      && row.comparison.fields.every(f=>Object.hasOwn(FIELD_LABELS,f.field)&&typeof f.changed==='boolean')
      && (['failed','needs_review'].includes(row.kind)||row.source?.values&&typeof row.source.values.chinese_title==='string'))
}
export function validJsonPage(data,{page=1,kind='all'}={}) {
  const allowed=['new','changed','unchanged','needs_review','removed']
  const impactKeys=['incoming_count','with_history','events_in_file','rounds_in_file','preserved_history','new_baselines','replaced_history','removed_count','removed_history_events','plans_in_file','preserved_plans','cleared_plans','replaced_plans','removed_plans']
  const curationKeys=['lists_in_file','added_lists','replaced_lists','removed_lists','preserved_lists','entries','linked_entries','unavailable_entries']
  return Boolean(data?.contract_version===CONTRACT&&data.source==='json'&&hash(data.file_digest)&&hash(data.snapshot)
    && countsValid(data.counts,allowed)&&data.page===page&&data.page_size===20&&natural(data.count)
    && data.count===(kind==='all'?sum(data.counts):(data.counts[kind]||0))&&Array.isArray(data.items)
    && data.items.length===Math.min(20,Math.max(0,data.count-(page-1)*20))&&data.restore&&typeof data.restore.token==='string'&&data.restore.token.length>0
    && impactKeys.every(k=>natural(data.restore[k]))&&data.restore.removed_count===(data.counts.removed||0)
    && data.restore.incoming_count===sum(data.counts)-(data.counts.removed||0)
    && ['preserve','replace'].includes(data.restore.curations?.mode)&&curationKeys.every(k=>natural(data.restore.curations[k]))
    && data.items.every(row=>allowed.includes(row.kind)&&(kind==='all'||row.kind===kind)&&typeof row.title==='string'&&Array.isArray(row.fields)
      && row.fields.every(f=>Object.hasOwn(FIELD_LABELS,f.field)&&typeof f.changed==='boolean'&&['replace','clear','preserve_if_uniquely_matched'].includes(f.effect))))
}
export function decisionFor(row, choice) {
  if(!row||row.applied||['failed','needs_review'].includes(row.kind)||!choice) return null
  if(row.kind==='new') return choice.action==='create'?{item_id:row.id,action:'create'}:null
  if(choice.action==='keep') return {item_id:row.id,action:'keep'}
  if(!['source','fill-empty'].includes(choice.action)) return null
  const available=new Map(row.comparison.fields.map(f=>[f.field,f]))
  const fields=[...new Set(choice.fields||[])]
  if(!fields.length||fields.some(k=>!available.has(k))) return null
  const clear_fields=fields.filter(k=>choice.action==='source'&&available.get(k).source_empty)
  if(clear_fields.some(k=>!choice.clear_fields?.includes(k))) return null
  return {item_id:row.id,action:choice.action,fields,clear_fields}
}
export function importError(error) {
  const status=error?.response?.status, data=error?.response?.data
  if(status===429)return '请求较频繁，请稍候再试；已读取进度与取舍保留。'
  if(typeof data?.detail==='string')return data.detail
  if(data&&typeof data==='object')return Object.entries(data).map(([key,value])=>`${FIELD_LABELS[key]||key}：${typeof value==='string'?value:JSON.stringify(value)}`).join('；').slice(0,1500)
  return error?.message||'读取失败，请稍后重试。'
}
function validReceipt(data,body,id) {
  return data?.contract_version===CONTRACT&&data.plan_id===id&&natural(data.revision)&&data.revision>body.revision&&typeof data.replayed==='boolean'
    && Array.isArray(data.results)&&data.results.length===body.decisions.length&&new Set(data.results.map(row=>row.record_id)).size===data.results.length
    && data.results.every((row,i)=>row.item_id===body.decisions[i].item_id&&row.action===body.decisions[i].action&&natural(row.record_id)&&row.record_id>0&&Array.isArray(row.fields)
      && new Set(row.fields).size===row.fields.length&&row.fields.every(k=>Object.hasOwn(FIELD_LABELS,k)&&(row.action==='create'||body.decisions[i].fields?.includes(k)))
      && (row.action!=='keep'||!row.fields.length)&&(row.action!=='source'||row.fields.length===body.decisions[i].fields.length))
}

// No private payloads enter browser storage. Reads may be canceled; uncertain
// writes retain their exact body/UUID until the original operation is checked.
export function createImportController({client,getSession,makeId=()=>crypto.randomUUID(),pause=ms=>new Promise(r=>setTimeout(r,ms)),onChanged=()=>{}}) {
  const listeners=new Set(), owner=getSession()
  let state={plan:null,data:null,page:1,kind:'all',choices:{},busy:'',error:'',notice:'',pending:null,receipt:null,createRequest:null,conflict:false}, generation=0, abort=null, disposed=false
  const emit=patch=>{state={...state,...patch};listeners.forEach(fn=>fn())}
  const current=run=>!disposed&&owner===getSession()&&generation===run
  const begin=busy=>{abort?.abort();abort=new AbortController();const run=++generation;emit({busy,error:''});return run}
  const fail=(run,error)=>{if(current(run)&&error.code!=='ERR_CANCELED')emit({error:importError(error)})}
  const finish=run=>{if(current(run))emit({busy:''})}
  const engine={
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,
    activate(){disposed=false},
    dispose(){disposed=true;generation++;abort?.abort()},
    stop(){if(state.busy==='applying')return;generation++;abort?.abort();emit({busy:''})},
    reset(){if(state.pending||state.busy)return false;emit({plan:null,data:null,choices:{},page:1,kind:'all',error:'',notice:'',receipt:null,createRequest:null,conflict:false});return true},
    choose(row,choice){if(state.busy||state.pending||!current(generation))return;const choices={...state.choices};if(choice)choices[row.id]={row,choice};else delete choices[row.id];emit({choices,error:''})},
    clear(){if(!state.busy&&!state.pending)emit({choices:{},error:''})},
    async start(uid){
      if(state.busy||state.pending||!current(generation))return
      const body=state.createRequest||{uid:uid.trim(),request_id:makeId()},run=begin('creating');emit({createRequest:body,notice:'',receipt:null})
      try{
        const {data}=await client.post('import-plans/',body,{signal:abort.signal,timeout:120000})
        if(!current(run))return
        if(!validPlan(data)||data.uid!==body.uid)throw new Error('来源方案返回不完整，保留原读取请求，请重试核对。')
        emit({plan:data,data:null,choices:{},page:1,kind:'all',createRequest:null,busy:''})
        await engine.scan()
      }catch(error){fail(run,error)}finally{finish(run)}
    },
    async scan(){
      if(state.busy||!state.plan||state.pending||!current(generation))return
      const run=begin('scanning')
      try{
        let plan=state.plan
        while(plan.status==='reading'){
          const {data}=await client.post(`import-plans/${plan.id}/scan/`,{cursor:plan.cursor},{signal:abort.signal,timeout:120000})
          if(!current(run))return
          if(!validPlan(data)||data.id!==plan.id||data.cursor<=plan.cursor&&data.status==='reading')throw new Error('来源读取进度异常，请重新核对。')
          plan=data;emit({plan})
          if(plan.status==='reading')await pause(1100)
          if(!current(run))return
        }
        emit({busy:''});await engine.read(1,'all')
      }catch(error){fail(run,error)}finally{finish(run)}
    },
    async read(page=state.page,kind=state.kind){
      if(state.busy||!state.plan||state.pending||!current(generation))return
      const run=begin('reading'),id=state.plan.id
      try{
        const {data}=await client.get(`import-plans/${id}/`,{params:{page,kind},signal:abort.signal})
        if(!current(run))return
        if(!validPage(data,{id,page,kind}))throw new Error('差异分页不完整，请重新读取；尚未应用。')
        const changed=state.plan.revision!==data.revision
        emit({plan:data,data,page,kind,...(changed?{choices:{},notice:'方案版本已变化，请按最新结果重新选择。'}:{})})
      }catch(error){fail(run,error)}finally{finish(run)}
    },
    async apply(){
      if(state.busy||!state.plan||!current(generation))return
      const choices=Object.values(state.choices),decisions=choices.map(({row,choice})=>decisionFor(row,choice))
      if(!state.pending&&(state.conflict||!decisions.length||decisions.length>50||decisions.some(d=>!d)||!state.plan.token||state.plan.status!=='ready'))return
      const body=state.pending||{revision:state.plan.revision,token:state.plan.token,operation_id:makeId(),decisions},id=state.plan.id,run=begin('applying')
      emit({pending:body,receipt:null})
      try{
        const {data}=await client.post(`import-plans/${id}/apply/`,body,{timeout:120000})
        if(!current(run))return
        if(!validReceipt(data,body,id))throw new Error('应用回执不完整，请核对原操作；不要重复创建取舍。')
        emit({plan:{...state.plan,revision:data.revision},pending:null,choices:{},receipt:data,notice:`已确认 ${data.results.length} 部作品的取舍。`,busy:''})
        try{onChanged()}catch{/* Successful writes remain successful if the outer view cannot refresh. */}
        await engine.read(state.page,state.kind)
      }catch(error){
        if(current(run)){
          const status=error.response?.status
          if(status&&status<500)emit({pending:null})
          if(status===409&&!String(error.response?.data?.detail).includes('确认依据已过期'))emit({conflict:true})
          fail(run,error)
        }
      }finally{finish(run)}
    },
  }
  return engine
}
