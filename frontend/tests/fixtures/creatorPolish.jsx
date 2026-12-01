import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import api from '../../src/api/api.js'
import CurationCollectDialog from '../../src/components/CurationCollectDialog.jsx'
import {RecommendationActions} from '../../src/components/recommendations/RecommendationCard.jsx'
import RecommendationDetailActions from '../../src/components/recommendations/RecommendationDetailActions.jsx'
import {RecommendationPlanContext} from '../../src/components/recommendations/RecommendationPlanEntry.jsx'
import {RecommendationCurationContext} from '../../src/components/recommendations/RecommendationCurationEntry.jsx'
import '../../src/index.css'
import '../../src/styles/recommendations.css'
import '../../src/styles/recommendations-theme.css'
import '../../src/styles/recommendations-layout.css'
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222']
const lists=ids.map((id,i)=>({id,title:`合成片单${i+1}`,description:'',pinned:false,archived:false,position:i,cover_entry_id:null,cover:null,entry_count:i===0?1:0,unavailable_count:0}))
window.polishWrites=[]
api.defaults.adapter=async config=>{
  let data
  const body=typeof config.data==='string'?JSON.parse(config.data):config.data
  if(config.url==='curations/membership/')data={contract_version:'journal.curations.membership.v1',version:7,results:ids.map((list_id,i)=>({list_id,record_ids:i===0&&body.record_ids.includes(1)?[1]:[]}))}
  else if(config.method==='post'){
    window.polishWrites.push(body)
    const existing=body.list_id===ids[0]&&body.record_ids.includes(1)?1:0
    data={contract_version:'journal.curations.v1',version:8,replayed:false,list_id:body.list_id,collection:lists.find(l=>l.id===body.list_id),outcome:{added_count:body.record_ids.length-existing,existing_count:existing}}
  }else data={contract_version:'journal.curations.v1',version:7,page:1,page_size:100,count:2,next_page:null,results:lists}
  return {data,status:200,statusText:'OK',headers:{},config}
}
const item={bangumiId:1,title:'合成推荐作品',watchStatus:null,contentRating:'non_adult'}
function App(){
  const [records,setRecords]=useState(null),[view,setView]=useState('')
  return <RecommendationPlanContext.Provider value={{open:()=>{}}}><RecommendationCurationContext.Provider value={{open:()=>{}}}>
    <main className="memphis-rec-container" style={{padding:20}}><h1>布局与重复收录隔离验收</h1>
    <div className="rec-featured-main" style={{maxWidth:1000}}><article className="rec-card rec-card--hero"><div className="rec-cover" aria-hidden="true"/><div className="rec-card-body"><h2>首推按钮自适应</h2><RecommendationActions item={item} onWant={()=>{}} onDetail={()=>{}}/></div></article></div>
    <div className="rec-grid" style={{maxWidth:420,gridTemplateColumns:'minmax(0,1fr)'}}><article className="rec-card"><div className="rec-card-body"><RecommendationActions item={item} onWant={()=>{}} onDetail={()=>{}}/></div></article></div>
    <div className="rec-detail-footer"><RecommendationDetailActions item={item} onWant={()=>{}} onClose={()=>{}} onSimilar={()=>{}} onResourceOpen={()=>{}}/></div>
    <button onClick={()=>setRecords([{id:1,title:'已收录作品'}])}>重复收录</button>
    <button onClick={()=>setRecords([{id:1,title:'已收录作品'},{id:2,title:'新作品'}])}>混合收录</button><output>{view}</output>
    {records&&<CurationCollectDialog records={records} onClose={()=>setRecords(null)} onViewList={id=>{setView(id);setRecords(null)}}/>}
    </main></RecommendationCurationContext.Provider></RecommendationPlanContext.Provider>
}
createRoot(document.getElementById('root')).render(<App/> )
