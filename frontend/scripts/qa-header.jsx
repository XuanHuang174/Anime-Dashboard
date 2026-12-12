import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {BrowserRouter} from 'react-router-dom'
import DashboardHeader from '../src/components/DashboardHeader.jsx'
import '../src/components/JournalToolbar.css'
import '../src/index.css'
import '../src/components/WatchPlans.css'
function Fixture(){const[preview,setPreview]=useState(false);return <div className="memphis-public memphis-dashboard" style={{padding:24,overflowX:"clip"}}><DashboardHeader isPreviewMode={preview} onTogglePreview={()=>setPreview(v=>!v)} onReturnHome={()=>{}} onFindResources={()=>{}} onAddAnime={()=>{}} onImportBangumi={()=>{}} onReviewIdentity={()=>{}} onCleanTags={()=>{}} onRatingPreferences={()=>{}} onRecordsImported={()=>{}} onExportCsv={()=>{}} onUnauthorized={()=>{}} showToast={()=>{}} workspaceNavigation={<nav className="plan-workspace-switch">{["手账","观看计划","回顾","片单","关注"].map((v,i)=><button key={v} aria-pressed={i===0}>{v}</button>)}</nav>}/></div>}
createRoot(document.getElementById('root')).render(<BrowserRouter><Fixture/></BrowserRouter>)
