import { useCallback, useLayoutEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { publicPosition, readPublicValue, recordPublicLocation, savePublicPosition, writePublicValue } from '../utils/publicReturn.js'

export function PublicHistoryTracker() {
  const location = useLocation()
  // Register before route children initialize their remembered controls.
  recordPublicLocation({...location,index:window.history.state?.idx})
  useLayoutEffect(() => {
    const save = () => savePublicPosition(location.key, window.scrollY)
    window.addEventListener('scroll', save, { passive:true })
    return () => window.removeEventListener('scroll', save)
  }, [location.key])
  return null
}

export function usePublicBrowseState(name, initial) {
  const location=useLocation()
  const remember=['/showcase','/featured','/universe'].includes(location.pathname)||location.pathname.startsWith('/shared/')
  const [value,setValue]=useState(() => (remember ? readPublicValue(location.key,name) : undefined) ?? (typeof initial==='function'?initial():initial))
  const set = useCallback(next => setValue(old => { const v=typeof next==='function'?next(old):next;if(remember)writePublicValue(location.key,name,v);return v }),[location.key,name,remember])
  return [value,set]
}

export function usePublicPositionRestore() {
  const location=useLocation()
  useLayoutEffect(() => {
    const saved=publicPosition(location.key)
    if(!saved?.y || !['/showcase','/featured','/universe'].includes(location.pathname) && !location.pathname.startsWith('/shared/'))return
    const y=saved.y;let frame;let done=false
    const cancel=()=>{done=true;observer.disconnect();cancelAnimationFrame(frame)}
    const restore=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
      if(done)return
      window.scrollTo({top:y,behavior:'instant'})
      if(Math.abs(window.scrollY-y)<3)cancel()
    })}
    const observer=new MutationObserver(restore)
    observer.observe(document.getElementById('public-content'),{childList:true,subtree:true})
    window.addEventListener('wheel',cancel,{passive:true});window.addEventListener('touchstart',cancel,{passive:true})
    restore()
    return()=>{cancel();window.removeEventListener('wheel',cancel);window.removeEventListener('touchstart',cancel)}
  },[location.key,location.pathname])
}
