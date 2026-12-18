import {useEffect,useRef,useState} from 'react'
import api from '../api/api.js'
import useSeriesSession,{seriesSession} from './useSeriesSession.js'
import {validateAiring} from '../utils/airing.js'
import {freshness,temporaryFailure,watchForeground} from '../utils/foregroundRefresh.js'

function structure(data){
  return JSON.stringify([data.period_start,data.period_end,data.results.map(r=>[r.key,r.date]),data.references.map(r=>r.item.bangumi_id)])
}

export default function useAiring(query,{privateView=false,work=null,enabled=true,refreshKey=0,review=false}={}){
  const session=useSeriesSession(),[resource,setResource]=useState({status:'loading'})
  const key=JSON.stringify([privateView?session:'public',work,query,enabled])
  const manual=useRef(null),revision=useRef(refreshKey)
  const owner=privateView?session:null
  useEffect(()=>{
    if(!enabled)return
    let active=true,current=null,request=null,stop
    const valid=()=>active&&(!privateView||owner===seriesSession())
    async function load(background=false){
      if(!valid()||request)return
      const controller=new AbortController()
      request=controller
      if(!current)setResource({key,status:'loading'})
      else setResource(old=>({...old,checking:true,warning:false}))
      let received=false
      try{
        const {data}=await api.get(`airing/${work?work+'/':privateView?'mine/':''}?${query}`,{
          signal:controller.signal,optionalAuth:true,connectionRetry:false
        })
        if(!valid())return
        received=true
        validateAiring(data,{session:owner,privateView})
        if(work&&[...data.results,...data.references,...(data.next_episode?[data.next_episode]:[])].some(row=>row.item?.bangumi_id!==work))throw Error('作品排程身份不一致。')
        // Keep the current public list stable until the reader accepts a reordered timeline.
        if(review&&background&&!privateView&&current&&data.source.precise_ready&&data.source.status!=='stale'&&structure(current)!==structure(data)){
          setResource({key,status:'ready',data:current,apply:()=>{
            if(!valid()||request)return
            current=data
            setResource({key,status:'ready',data})
          }})
        }else{
          current=data
          setResource({key,status:'ready',data})
        }
      }catch(error){
        if(!valid())return
        if(current&&!received&&temporaryFailure(error)){
          setResource({key,status:'ready',data:current,warning:true})
        }else{
          current=null
          setResource({key,status:'error',error})
        }
      }finally{
        request=null
        if(active&&!background){
          stop?.()
          stop=watchForeground({ttl:privateView?freshness.private:freshness.airing,personal:privateView,run:()=>load(true)})
        }
      }
    }
    manual.current=()=>load()
    void load()
    return()=>{active=false;manual.current=null;request?.abort();stop?.()}
  },[key,owner,privateView,work,enabled,query,review])
  useEffect(()=>{
    if(revision.current===refreshKey)return
    revision.current=refreshKey
    manual.current?.()
  },[refreshKey])
  return {...(enabled&&resource.key===key?resource:{status:'loading'}),reload:()=>manual.current?.()}
}
