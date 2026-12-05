// Short-lived form controller. Unknown saves retain the exact original UUID and
// body; stale account responses can never populate the next account's form.
export function createExplicitOperation({client,url,getSession,validate,initial=null,method='post',uuid=()=>crypto.randomUUID()}) {
  const owner=getSession(),listeners=new Set();let alive=true,serial=0,abort
  let state={data:initial,status:initial===null?'idle':'ready',pending:null,error:'',conflict:false}
  const emit=patch=>{state={...state,...patch};listeners.forEach(fn=>fn())}
  const current=id=>alive&&id===serial&&getSession()===owner
  const fail=error=>error?.response?.status===409?'内容已在别处变化，请重新读取并核对。':error?.response?.status===429?'操作较频繁，请稍后再试。':error?.response?.status===400?'填写内容未通过校验，请检查后重试。':error?.response?.status===401?'登录已过期，请重新登录后核对。':'请求暂未确认，请重试。'
  const read=async()=>{
    if(!alive||state.pending||state.status==='saving')return false
    const id=++serial;abort?.abort();abort=new AbortController();emit({status:'loading',error:''})
    try{const {data}=await client.get(url,{signal:abort.signal,connectionRetry:false});if(!current(id))return false;validate(data,owner);emit({data,status:'ready',conflict:false});return true}
    catch(error){if(current(id))emit({status:'error',error:fail(error)});return false}
  }
  return {subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},getSnapshot:()=>state,
    activate(){alive=true},dispose(){alive=false;serial++;abort?.abort();state={data:null,status:'idle',pending:null,error:'',conflict:false};listeners.clear()},read,
    async submit(values,retry=false){
      if(!alive||getSession()!==owner||state.status==='saving'||state.status==='loading'||state.conflict||state.pending&&!retry)return false
      const uncertain=retry&&Boolean(state.pending)
      const body=retry?state.pending:{...values,operation_id:uuid()};if(!body)return false
      const id=++serial;abort?.abort();abort=new AbortController();emit({status:'saving',pending:body,error:''})
      try{const {data}=await client[method](url,body,{signal:abort.signal,connectionRetry:false});if(!current(id))return false;validate(data,owner);emit({data,status:'ready',pending:null,error:''});return data}
      catch(error){if(current(id)){const status=error?.response?.status,known=status>=400&&status<500,unresolved=uncertain||!known;emit({status:'error',pending:unresolved?body:null,conflict:status===409&&!unresolved,error:unresolved?(status===429?'重试受到限流，原操作结果仍未确认。请稍后重试原操作，不要重新提交。':'保存结果尚未确认，请重试原操作；不要重复提交新的操作。'):fail(error)})}return false}
    }}
}
