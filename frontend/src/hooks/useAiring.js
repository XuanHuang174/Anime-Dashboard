import {useEffect,useState} from 'react'
import api from '../api/api.js'
import useSeriesSession,{seriesSession} from './useSeriesSession.js'
import {validateAiring} from '../utils/airing.js'

export default function useAiring(query,{privateView=false,work=null,enabled=true,refreshKey=0}={}){
  const session=useSeriesSession(),[attempt,retry]=useState(0),[resource,setResource]=useState({status:'loading'})
  const key=`${privateView?session:'public'}:${work||''}:${query}:${enabled}`
  useEffect(()=>{
    if(!enabled)return
    const abort=new AbortController();setResource({key,status:'loading'})
    api.get(`airing/${work?work+'/':privateView?'mine/':''}?${query}`,{signal:abort.signal,optionalAuth:true,connectionRetry:false}).then(({data})=>{
      if(!abort.signal.aborted&&(!privateView||session===seriesSession())){validateAiring(data,{session,privateView});if(work&&[...data.results,...data.references,...(data.next_episode?[data.next_episode]:[])].some(row=>row.item?.bangumi_id!==work))throw Error('作品排程身份不一致。');setResource({key,status:'ready',data})}
    }).catch(error=>{if(!abort.signal.aborted&&(!privateView||session===seriesSession()))setResource({key,status:'error',error})})
    return()=>abort.abort()
  },[key,attempt,refreshKey,session,privateView,work,enabled])
  useEffect(()=>{if(!enabled)return;let dirty=false;const flush=()=>{if(dirty&&!document.querySelector('dialog[open],.discovery-entry-form,.plan-form')){dirty=false;retry(n=>n+1)}},check=()=>{dirty=true;flush()},stored=e=>{if(e.key==='anime-dashboard:recommendation-invalidate:v1')check()};const observer=new MutationObserver(flush);observer.observe(document.body,{childList:true,subtree:true});window.addEventListener('focus',check);window.addEventListener('recommendation-data-changed',check);window.addEventListener('storage',stored);return()=>{observer.disconnect();window.removeEventListener('focus',check);window.removeEventListener('recommendation-data-changed',check);window.removeEventListener('storage',stored)}},[enabled])
  return {...(resource.key===key?resource:{status:'loading'}),reload:()=>retry(n=>n+1)}
}
