import { useId,useState } from 'react'
import { useLocation } from 'react-router-dom'
import { discoveryPosition,rememberDiscovery } from '../utils/discovery.js'
import './Disclosure.css'

// The trigger remains a flex item in its original row; only the body starts
// a new row. Changing the explanation width never relocates its trigger.
export default function WorkspaceDisclosure({label,name,children}) {
  const id=useId(),location=useLocation()
  const [open,setOpen]=useState(()=>Boolean(name&&discoveryPosition(location.key)?.expanded?.includes(name)))
  const toggle=()=>{
    const next=!open;setOpen(next)
    if(name){const saved=discoveryPosition(location.key)||{};rememberDiscovery(location.key,{...saved,expanded:[...(saved.expanded||[]).filter(n=>n!==name),...(next?[name]:[])]})}
  }
  return <div className="workspace-disclosure"><button type="button" className="workspace-disclosure-trigger" aria-expanded={open} aria-controls={open?id:undefined} data-ranking-section={name} onClick={toggle}><span className="disclosure-marker" aria-hidden="true">{open?'▾':'▸'}</span><span className="disclosure-label">{label}</span></button>{open&&<div id={id} className="workspace-disclosure-body">{children}</div>}</div>
}
