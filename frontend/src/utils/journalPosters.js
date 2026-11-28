import {importError,uuid} from './importWorkspace.js'
const states=['pending','processing','saved','failed','skipped']
const natural=n=>Number.isSafeInteger(n)&&n>=0
export function validPosterSummary(data,page=1){
  return data?.contract==='journal.posters.v1'&&data.page===page&&data.page_size===20&&natural(data.remaining)
    &&data.counts&&Object.entries(data.counts).every(([k,n])=>states.includes(k)&&natural(n))
    &&data.remaining===['pending','processing','failed'].reduce((n,k)=>n+(data.counts[k]||0),0)
    &&Array.isArray(data.jobs)&&data.jobs.length===Math.min(20,Math.max(0,data.remaining-(page-1)*20))
    &&new Set(data.jobs.map(j=>j.id)).size===data.jobs.length
    &&data.jobs.every(j=>uuid(j.id)&&states.includes(j.state)&&typeof j.title==='string'&&natural(j.retry_after))
}

// Durable work lives on the server. Closing pauses the queue after the current
// image; neither reload nor a status read authorizes additional writes.
export function createPosterController({client,getSession,onChanged=()=>{},makeId=()=>crypto.randomUUID()}){
  const owner=getSession(),listeners=new Set(),autoSeen=new Set()
  let alive=true,active=false,paused=true,running=false,blocked=false,queue=[]
  let state={data:null,preview:null,repairRequest:null,busy:'',error:'',notice:'',done:0,total:0}
  const valid=()=>alive&&getSession()===owner
  const emit=patch=>{if(valid()){state={...state,...patch};listeners.forEach(fn=>fn())}}
  async function load(page=1){
    const {data}=await client.get('journal-posters/',{params:{page}})
    if(!valid())return null
    if(!validPosterSummary(data,page))throw new Error('海报进度不完整，请刷新后重试。')
    emit({data});return data
  }
  async function drain(){
    if(running||state.busy||paused||!active||!valid())return
    running=true;emit({busy:'running',error:''})
    let changed=false,lastRefresh=0
    try{
      while(queue.length&&active&&!paused&&valid()){
        const id=queue.shift()
        try{
          const {data}=await client.post(`journal-posters/${id}/run/`,{},{timeout:120000})
          if(!valid())return
          if(data?.id!==id||!states.includes(data.state)||!natural(data.retry_after))throw new Error('海报回执不完整。')
          changed ||= data.state==='saved'
          emit({done:state.done+1})
          if(data.state==='failed'&&data.error_code==='storage'){
            paused=true;blocked=true;emit({error:'作品已经保存。媒体存储暂时不可用，剩余海报已保留，请稍后继续补存。'});break
          }
          if(changed&&(lastRefresh===0||state.done%5===0||Date.now()-lastRefresh>2000)){
            try{onChanged()}catch{/* Media success survives a view refresh failure. */}
            changed=false;lastRefresh=Date.now()
          }
        }catch(e){
          if(valid()){queue.unshift(id);paused=true;blocked=true;emit({error:`作品已经保存。海报结果待核对，请刷新进度后再继续：${importError(e)}`})}
          break
        }
      }
      if(valid())await load()
      if(changed&&valid())onChanged()
      if(valid())emit({notice:paused?'海报处理已暂停，未处理任务已保留。':state.data?.counts.failed?'本轮海报处理结束，失败项可以单独重试。':'本轮海报保存完成。'})
    }catch(e){emit({error:`作品已经保存，海报进度读取失败：${importError(e)}`})}
    finally{running=false;emit({busy:''})}
  }
  function enqueue(ids,automatic=false){
    if(!Array.isArray(ids)||!ids.every(uuid))return
    const incoming=[...new Set(ids)].filter(id=>!queue.includes(id)&&(!automatic||!autoSeen.has(id)))
    if(automatic)incoming.forEach(id=>autoSeen.add(id))
    if(!incoming.length)return
    if(automatic&&blocked){queue.push(...incoming);void load().catch(()=>{});return}
    if(!running){queue=[];emit({done:0,total:incoming.length})}else emit({total:state.total+incoming.length})
    queue.push(...incoming);paused=false;void drain()
  }
  return {
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,
    activate(){alive=true},dispose(){alive=false;paused=true},
    setActive(value){active=value;if(!active)paused=true},
    enqueue:ids=>enqueue(ids,true),pause(){paused=true;emit({notice:'将在当前海报处理完成后暂停，其余任务保留。'})},
    async refresh(){try{await load();emit({error:''})}catch(e){emit({error:importError(e)})}},
    async check(){
      if(state.busy||!valid())return
      emit({busy:'checking',error:''})
      try{const {data}=await client.get('journal-posters/preview/');if(!valid())return
        if(data?.contract!=='journal.posters.v1'||!natural(data.eligible)||typeof data.token!=='string')throw new Error('海报检查不完整。')
        emit({preview:data,repairRequest:null})
      }catch(e){emit({error:importError(e)})}finally{emit({busy:''});void drain()}
    },
    cancel(){if(!state.busy)emit({preview:null,repairRequest:null})},
    async repair(){
      if(state.busy||!state.preview||!valid())return
      const body=state.repairRequest||{token:state.preview.token,request_id:makeId()}
      emit({busy:'preparing',repairRequest:body,error:''})
      try{const {data}=await client.post('journal-posters/',body);if(!valid())return
        if(!validPosterSummary(data)||!Array.isArray(data.job_ids)||!data.job_ids.every(uuid))throw new Error('补存任务回执不完整。')
        blocked=false;emit({data,preview:null,repairRequest:null,busy:''});enqueue(data.job_ids)
      }catch(e){emit({error:`补存任务尚待核对，可重试本次确认或刷新进度：${importError(e)}`})}finally{if(!running)emit({busy:''})}
    },
    async resume(){
      if(state.busy||!valid())return
      emit({busy:'checking',error:''})
      try{
        const ids=[];let count
        for(let page=1;;page++){
          const data=await load(page);if(!valid()||!data)return
          if(count!==undefined&&count!==data.remaining)throw new Error('海报进度已变化，请刷新后再继续。')
          count=data.remaining;ids.push(...data.jobs.filter(j=>j.retry_after===0).map(j=>j.id))
          if(page*20>=count)break
        }
        if(new Set(ids).size!==ids.length)throw new Error('海报分页已变化，请刷新后重试。')
        queue=[];blocked=false;emit({busy:''});enqueue(ids)
      }catch(e){emit({error:importError(e)})}finally{if(!running)emit({busy:''})}
    },
    retry(id){if(!state.busy&&uuid(id)){blocked=false;enqueue([id])}},
  }
}
