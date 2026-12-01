export const CONTRACT = 'journal.import-plan.v1'
export const FIELD_LABELS = { chinese_title:'中文名称', japanese_title:'日文名称', airing_period:'放送季度', studio:'制作公司', episodes:'话数情况', description:'剧情简介', poster_url:'海报地址', bangumi_url:'Bangumi 链接', base_tags:'题材标签', personal_score:'个人评分', watch_status:'观看状态', watched_eps:'已看集数', total_eps:'总集数', review:'个人评价', custom_tags:'自定义标签', tag_colors:'标签配色', baike_url:'百科链接', watch_history:'观看历程', watch_plan:'观看计划' }
export const KIND_LABELS = {all:'全部',new:'新增',changed:'有差异',conflict:'双方均修改',unchanged:'无变化',needs_review:'待确认匹配',failed:'读取失败',removed:'将移除'}
export const CHANGE_LABELS = {same:'一致',first_review:'首次核对',source_only:'仅来源变化',local_only:'仅本地变化',conflict:'双方均修改',acknowledged:'已确认保留差异'}
const kinds = ['new','changed','conflict','unchanged','needs_review','failed']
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
  const follows=data?.restore?.creator_follows
  return Boolean(data?.contract_version===CONTRACT&&data.source==='json'&&hash(data.file_digest)&&hash(data.snapshot)
    && countsValid(data.counts,allowed)&&data.page===page&&data.page_size===20&&natural(data.count)
    && data.count===(kind==='all'?sum(data.counts):(data.counts[kind]||0))&&Array.isArray(data.items)
    && data.items.length===Math.min(20,Math.max(0,data.count-(page-1)*20))&&data.restore&&typeof data.restore.token==='string'&&data.restore.token.length>0
    && impactKeys.every(k=>natural(data.restore[k]))&&data.restore.removed_count===(data.counts.removed||0)
    && data.restore.incoming_count===sum(data.counts)-(data.counts.removed||0)
    && ['preserve','replace'].includes(data.restore.curations?.mode)&&curationKeys.every(k=>natural(data.restore.curations[k]))
    && (follows===undefined||follows&&['preserve','replace'].includes(follows.mode)&&['preserved','incoming','added','removed','changed'].every(k=>natural(follows[k])))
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
  const conflicts=fields.filter(k=>available.get(k).change_type==='conflict')
  if(conflicts.some(k=>!choice.conflict_fields?.includes(k)))return null
  return {item_id:row.id,action:choice.action,fields,clear_fields,...(conflicts.length?{conflict_fields:conflicts}:{})}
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
    && (data.poster_job_ids===undefined||Array.isArray(data.poster_job_ids)&&data.poster_job_ids.length<=body.decisions.length&&data.poster_job_ids.every(uuid))
    && Array.isArray(data.results)&&data.results.length===body.decisions.length&&new Set(data.results.map(row=>row.record_id)).size===data.results.length
    && data.results.every((row,i)=>row.item_id===body.decisions[i].item_id&&row.action===body.decisions[i].action&&natural(row.record_id)&&row.record_id>0&&Array.isArray(row.fields)
      && new Set(row.fields).size===row.fields.length&&row.fields.every(k=>Object.hasOwn(FIELD_LABELS,k)&&(row.action==='create'||body.decisions[i].fields?.includes(k)))
      && (row.action!=='keep'||!row.fields.length)&&(row.action!=='source'||row.fields.length===body.decisions[i].fields.length))
}

// No private payloads enter browser storage. Reads may be canceled; uncertain
// writes retain their exact body/UUID until the original operation is checked.
export function createImportController({client,getSession,makeId=()=>crypto.randomUUID(),pause=ms=>new Promise(r=>setTimeout(r,ms)),onChanged=()=>{},durable=false}) {
  const listeners=new Set(), owner=getSession()
  let state={plan:null,data:null,page:1,kind:'all',choices:{},busy:'',error:'',notice:'',pending:null,receipt:null,createRequest:null,conflict:false,draftDirty:false,draftSaving:false,tasks:null,undoPending:null,quick:null,quickRunning:false,quickProgress:null}, generation=0, abort=null, disposed=false,draftJob=null,choiceSerial=0,applying=false,quickStop=false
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
    reset(){if(state.pending||state.busy||state.draftSaving||state.quickRunning)return false;choiceSerial++;emit({plan:null,data:null,choices:{},page:1,kind:'all',error:'',notice:'',receipt:null,createRequest:null,conflict:false,draftDirty:false,undoPending:null,quick:null,quickProgress:null});return true},
    choose(row,choice){if(state.busy||state.pending||!current(generation))return;const choices={...state.choices};if(choice)choices[row.id]={row,choice};else delete choices[row.id];choiceSerial++;emit({choices,error:'',draftDirty:durable})},
    clear(){if(!state.busy&&!state.pending){choiceSerial++;emit({choices:{},error:'',draftDirty:durable})}},
    discardLocalDraft(){if(!state.busy&&!state.pending&&!state.draftSaving){choiceSerial++;emit({choices:{},draftDirty:false,error:''})}},
    async saveDraft(){
      if(!durable||!state.plan||!state.draftDirty)return true
      if(draftJob){const okay=await draftJob;return okay&&state.draftDirty?engine.saveDraft():okay}
      if(state.pending||!current(generation))return false
      const serial=choiceSerial,id=state.plan.id,version=state.plan.revision
      const choices=Object.values(state.choices).map(({row,choice})=>({item_id:row.id,action:choice.action,fields:choice.fields||[],clear_fields:choice.clear_fields||[],conflict_fields:choice.conflict_fields||[]}))
      emit({draftSaving:true})
      draftJob=(async()=>{
        try{
          const {data}=await client.post(`import-plans/${id}/control/`,{action:'draft',revision:version,choices})
          if(disposed||owner!==getSession()||state.plan?.id!==id)return false
          if(!validPlan(data)||data.revision<=version)throw new Error('草稿保存回执不完整，请重新打开任务核对。')
          emit({plan:data,draftDirty:serial!==choiceSerial});return true
        }catch(e){if(!disposed&&owner===getSession())emit({error:`草稿尚未保存：${importError(e)}`});return false}
        finally{draftJob=null;if(!disposed&&owner===getSession())emit({draftSaving:false})}
      })()
      return draftJob
    },
    async tasks(page=1){
      if(state.busy||state.draftSaving||!current(generation))return
      const run=begin('tasks')
      try{const {data}=await client.get('import-plans/',{params:{page},signal:abort.signal});if(!current(run))return
        if(data?.contract_version!==CONTRACT||data.page!==page||data.page_size!==10||!natural(data.count)||!Array.isArray(data.results)||data.results.length!==Math.min(10,Math.max(0,data.count-(page-1)*10))||!data.results.every(validPlan))throw new Error('任务列表不完整，请重试。')
        emit({tasks:data})
      }catch(e){fail(run,e)}finally{finish(run)}
    },
    async load(id){
      if(state.busy||state.draftSaving||state.pending||!current(generation))return
      if(state.draftDirty&&!await engine.saveDraft())return
      const run=begin('reading')
      try{const {data}=await client.get(`import-plans/${id}/`,{params:{page:1,kind:'all'},signal:abort.signal});if(!current(run))return
        if(!validPage(data,{id})||durable&&(data.lifecycle_version!==3||!Array.isArray(data.draft)||!Array.isArray(data.draft_items)))throw new Error('任务恢复资料不完整，请先更新后端并重试。')
        const byId=new Map((data.draft_items||[]).map(row=>[row.id,row])),choices={}
        for(const choice of data.draft||[]){const row=byId.get(choice.item_id);if(row&&!row.applied)choices[row.id]={row,choice}}
        choiceSerial++;emit({plan:data,data,page:1,kind:'all',choices,pending:data.pending||null,receipt:data.latest_operation?.receipt||null,posterRequest:null,conflict:false,draftDirty:false,undoPending:null,quick:null,quickProgress:null,notice:'已恢复本人任务与服务端草稿，请核对后继续。'})
      }catch(e){fail(run,e)}finally{finish(run)}
    },
    async control(action,extra={}){
      if(state.busy||state.draftSaving||!state.plan||!current(generation))return
      if(!await engine.saveDraft())return
      const run=begin('controlling'),id=state.plan.id
      try{const {data}=await client.post(`import-plans/${id}/control/`,{action,revision:state.plan.revision,...extra});if(!current(run))return
        if(!validPlan(data)||data.id!==id)throw new Error('任务操作回执不完整，请重新打开任务核对。')
        const retained=new Set((data.retained_draft||[]).map(d=>d.item_id))
        emit({plan:data,busy:'',quick:null,...(['refresh','match'].includes(action)?{choices:Object.fromEntries(Object.entries(state.choices).filter(([id])=>retained.has(id))),draftDirty:false,conflict:false,notice:action==='match'?'已确认作品匹配，请核对更新摘要；手账内容保持原样。':'已刷新比较，仍有效的跨页选择已保留。'}:{}),...(action==='resolve'?{pending:null,receipt:data.resolved||null,notice:data.not_applied?'原请求未应用，已阻止迟到写入，可重新核对后确认。':'已核对原应用回执。'}:{})})
        if(action==='match')onChanged()
        if(action==='resolve'&&data.resolved){emit({choices:{},draftDirty:false});onChanged()}
        await engine.read()
      }catch(e){fail(run,e)}finally{finish(run)}
    },
    async pause(){engine.stop();if(!await engine.saveDraft())return;await engine.control('pause')},
    stopQuick(){quickStop=true;emit({notice:'将在当前批次完成后暂停；剩余作品不会自动导入。'})},
    chooseQuick(id,checked){if(state.quick&&!state.busy&&!state.quickRunning&&!state.pending){const excluded=new Set(state.quick.excluded);if(checked)excluded.delete(id);else excluded.add(id);emit({quick:{...state.quick,excluded:[...excluded]}})}},
    async previewQuick(){
      if(state.busy||state.quickRunning||state.pending||!state.plan?.token||state.plan.paused||!current(generation))return
      if(!await engine.saveDraft())return
      const run=begin('quick-reading'),plan=state.plan,rows=[]
      try{
        for(let page=1;;page++){
          const {data}=await client.get(`import-plans/${plan.id}/`,{params:{page,kind:'new'},signal:abort.signal})
          if(!current(run))return
          if(!validPage(data,{id:plan.id,page,kind:'new'})||data.revision!==plan.revision)throw new Error('收藏比较已变化，请刷新任务后重新查看快速导入摘要。')
          rows.push(...data.items.filter(row=>!row.applied))
          if(page*20>=data.count)break
        }
        emit({quick:{planId:plan.id,revision:plan.revision,rows,excluded:rows.filter(r=>r.comparison.reimport).map(r=>r.id)},quickProgress:null})
      }catch(e){fail(run,e)}finally{finish(run)}
    },
    async applyQuick(){
      if(state.busy||state.quickRunning||state.pending||state.conflict||state.undoPending||!state.plan?.token||state.plan.paused||!state.quick||state.quick.planId!==state.plan.id||state.quick.revision!==state.plan.revision||!current(generation))return
      const rows=state.quick.rows.filter(row=>!state.quick.excluded.includes(row.id))
      if(!rows.length)return
      const ownerPlan=state.plan.id;quickStop=false;emit({quickRunning:true,quickProgress:{done:0,total:rows.length}})
      try{
        for(let start=0;start<rows.length;start+=50){
          if(quickStop||!current(generation)||state.plan?.id!==ownerPlan||state.pending||state.error)break
          const batch=rows.slice(start,start+50)
          choiceSerial++;emit({choices:Object.fromEntries(batch.map(row=>[row.id,{row,choice:{action:'create',fields:[],clear_fields:[]}}])),draftDirty:durable})
          await engine.apply()
          if(!current(generation)||state.pending||state.error||!state.receipt)break
          emit({quickProgress:{done:start+batch.length,total:rows.length}})
        }
      }finally{
        if(!disposed&&owner===getSession()){
          const done=state.quickProgress?.done||0
          emit({quickRunning:false,quick:null,notice:state.pending?'本批结果待核对，请先检查上次提交结果，再确认剩余导入。':`本次已导入 ${done} / ${rows.length} 部新作品${done<rows.length?'，剩余作品可重新查看摘要后继续':'。已有手账内容保持原样。'}`})
        }
      }
    },
    async retryFailed(row){
      if(state.busy||state.pending||state.quickRunning||!state.plan||!current(generation)||!await engine.saveDraft())return
      const run=begin('retrying'),id=state.plan.id
      try{
        const {data}=await client.post(`import-plans/${id}/scan/`,{cursor:row.position,retry_item_id:row.id},{signal:abort.signal,timeout:120000})
        if(!current(run))return
        if(!validPlan(data)||data.id!==id)throw new Error('重试回执不完整，请重新打开任务。')
        emit({plan:data,busy:'',quick:null});await engine.read()
      }catch(e){fail(run,e)}finally{finish(run)}
    },
    async undo(operationId){
      if(state.busy||state.draftSaving||state.pending||!state.plan||!current(generation))return
      if(!await engine.saveDraft())return
      const body=state.undoPending||{operation_id:operationId,undo_id:makeId()},id=state.plan.id,run=begin('undoing')
      emit({undoPending:body})
      try{const {data}=await client.post(`import-plans/${id}/undo/`,body);if(!current(run))return
        if(data?.contract_version!==CONTRACT||data.plan_id!==id||data.undo_id!==body.undo_id||!Array.isArray(data.results)||!data.results.every(r=>['restored','removed','skipped'].includes(r.status)))throw new Error('撤销回执不完整，请重试原撤销核对。')
        emit({plan:{...state.plan,revision:data.revision},undoPending:null,choices:{},draftDirty:false,notice:`条件撤销完成：恢复 ${data.results.filter(r=>r.status==='restored').length} 部，移除新增 ${data.results.filter(r=>r.status==='removed').length} 部，保留后续修改 ${data.results.filter(r=>r.status==='skipped').length} 部。`,busy:''});onChanged();await engine.read()
      }catch(e){if(current(run)&&e.response?.status&&e.response.status<500)emit({undoPending:null});fail(run,e)}finally{finish(run)}
    },
    async start(uid){
      if(state.busy||state.pending||!current(generation))return
      const body=state.createRequest||{uid:uid.trim(),request_id:makeId()},run=begin('creating');emit({createRequest:body,notice:'',receipt:null})
      try{
        const {data}=await client.post('import-plans/',body,{signal:abort.signal,timeout:120000})
        if(!current(run))return
        if(!validPlan(data)||data.uid!==body.uid||durable&&data.lifecycle_version!==3)throw new Error('来源方案返回不完整，请更新后端；保留原读取请求供核对。')
        emit({plan:data,data:null,choices:{},page:1,kind:'all',createRequest:null,busy:'',quick:null,quickProgress:null})
        await engine.scan()
      }catch(error){fail(run,error)}finally{finish(run)}
    },
    async scan(){
      if(state.busy||!state.plan||state.pending||!current(generation))return
      const run=begin('scanning')
      try{
        let plan=state.plan
        while(plan.status==='reading'&&!plan.paused){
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
      if(state.draftDirty&&!await engine.saveDraft())return
      const run=begin('reading'),id=state.plan.id
      try{
        const {data}=await client.get(`import-plans/${id}/`,{params:{page,kind},signal:abort.signal})
        if(!current(run))return
        if(!validPage(data,{id,page,kind}))throw new Error('差异分页不完整，请重新读取；尚未应用。')
        const changed=state.plan.revision!==data.revision
        emit({plan:data,data,page,kind,...(changed?{choices:{},quick:null,notice:'方案版本已变化，请按最新结果重新选择。'}:{})})
      }catch(error){fail(run,error)}finally{finish(run)}
    },
    async apply(){
      if(state.busy||applying||!state.plan||!current(generation))return
      applying=true
      const choices=Object.values(state.choices),decisions=choices.map(({row,choice})=>decisionFor(row,choice))
      if(!state.pending&&(state.conflict||!decisions.length||decisions.length>50||decisions.some(d=>!d)||!state.plan.token||state.plan.status!=='ready')){applying=false;return}
      const run=begin('applying')
      if(durable&&!state.pending&&!await engine.saveDraft()){applying=false;finish(run);return}
      const retry=!!state.pending,body=state.pending||{revision:state.plan.revision,token:state.plan.token,operation_id:makeId(),decisions},id=state.plan.id
      emit({pending:body,receipt:null})
      try{
        if(durable&&!retry){await client.post(`import-plans/${id}/control/`,{action:'prepare',revision:body.revision,request:body});if(!current(run))return}
        const {data}=await client.post(`import-plans/${id}/apply/`,body,{timeout:120000})
        if(!current(run))return
        if(!validReceipt(data,body,id))throw new Error('应用回执不完整，请核对原操作；不要重复创建取舍。')
        emit({plan:{...state.plan,revision:data.revision},pending:null,choices:{},draftDirty:false,receipt:data,posterRequest:{ids:data.poster_job_ids||[],operation:data.operation_id},notice:`已确认 ${data.results.length} 部作品的取舍。`,busy:'',...(!state.quickRunning?{quick:null}:{})})
        try{onChanged()}catch{/* Successful writes remain successful if the outer view cannot refresh. */}
        await engine.read(state.page,state.kind)
      }catch(error){
        if(current(run)){
          const status=error.response?.status
          if(!durable&&status&&status<500)emit({pending:null})
          if(status===409&&!String(error.response?.data?.detail).includes('确认依据已过期'))emit({conflict:true})
          fail(run,error)
        }
      }finally{applying=false;finish(run)}
    },
  }
  return engine
}
