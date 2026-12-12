import {useEffect,useId,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {useGSAP} from '@gsap/react'
import gsap from 'gsap'
import api from '../api/api.js'
gsap.registerPlugin(useGSAP)
const secondaryButtonClass = 'border-[3px] border-black bg-[#f4f1ea] px-4 py-3 text-sm font-black text-black shadow-[5px_5px_0_#111] transition-none hover:bg-white active:translate-x-[5px] active:translate-y-[5px] active:shadow-none disabled:cursor-not-allowed disabled:opacity-50'
const primaryButtonClass = 'border-[3px] border-black bg-[#ff6b9d] px-4 py-3 text-sm font-black text-black shadow-[5px_5px_0_#111] transition-none hover:bg-[#4ecdc4] active:translate-x-[5px] active:translate-y-[5px] active:shadow-none disabled:cursor-not-allowed disabled:opacity-50'

export default function PushNotificationDialog({enabled,onClose,onSaved,showToast,onBusyChange}) {
  const pendingPushState=enabled,titleId=useId()
  const pushConfirmOverlayRef=useRef(null),pushConfirmModalRef=useRef(null),onCloseRef=useRef(onClose),busyRef=useRef(false)
  onCloseRef.current=onClose
  const [isUpdatingPush,setIsUpdatingPush]=useState(false),[pushError,setPushError]=useState('')
  busyRef.current=isUpdatingPush
  useEffect(()=>{onBusyChange?.(isUpdatingPush)},[isUpdatingPush,onBusyChange])
  const { contextSafe: pushConfirmContextSafe } = useGSAP(() => {
    if (
      pendingPushState === null
      || !pushConfirmOverlayRef.current
      || !pushConfirmModalRef.current
    ) return undefined

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      gsap.set(
        [pushConfirmOverlayRef.current, pushConfirmModalRef.current, '.push-confirm-piece'],
        { clearProps: 'all' },
      )
      return undefined
    }

    const timeline = gsap.timeline()
    timeline
      .fromTo(
        pushConfirmOverlayRef.current,
        { autoAlpha: 0 },
        { autoAlpha: 1, duration: 0.16, ease: 'power1.out' },
      )
      .fromTo(
        pushConfirmModalRef.current,
        { autoAlpha: 0, scale: 0.72, y: -42, rotation: pendingPushState ? -2 : 2 },
        {
          autoAlpha: 1,
          scale: 1,
          y: 0,
          rotation: 0,
          duration: 0.48,
          ease: 'back.out(1.7)',
          clearProps: 'transform,opacity,visibility',
        },
        0,
      )
      .fromTo(
        '.push-confirm-piece',
        { autoAlpha: 0, y: -14, scale: 0.95 },
        {
          autoAlpha: 1,
          y: 0,
          scale: 1,
          duration: 0.28,
          stagger: 0.05,
          ease: 'back.out(1.5)',
          clearProps: 'transform,opacity,visibility',
        },
        0.14,
      )

    return () => timeline.kill()
  }, {
    scope: pushConfirmOverlayRef,
    dependencies: [pendingPushState],
    revertOnUpdate: true,
  })

  const playPushConfirmExit = pushConfirmContextSafe(() => {
    if (
      !pushConfirmModalRef.current
      || !pushConfirmOverlayRef.current
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      onCloseRef.current()
      return
    }

    gsap.killTweensOf([pushConfirmModalRef.current, pushConfirmOverlayRef.current])
    gsap.timeline({ onComplete: () => onCloseRef.current() })
      .to(pushConfirmModalRef.current, {
        y: 38,
        scale: 0.84,
        rotation: pendingPushState ? 2 : -2,
        autoAlpha: 0,
        duration: 0.24,
        ease: 'power3.in',
      })
      .to(pushConfirmOverlayRef.current, {
        autoAlpha: 0,
        duration: 0.12,
        ease: 'power2.in',
      }, '-=0.08')
  })

  const confirmPushChange = async () => {
    if (pendingPushState === null) return
    setPushError('')
    setIsUpdatingPush(true)
    try {
      const response = await api.patch('user/profile/', {
        is_push_enabled: pendingPushState,
      })
      onSaved?.(response.data)
      showToast?.(
        pendingPushState ? '新番推送通知已开启。' : '新番推送通知已关闭。',
        'success',
      )
      playPushConfirmExit()
    } catch (requestError) {
      setPushError(requestError.response?.data?.detail || '推送设置更新失败，请稍后重试。')
    } finally {
      setIsUpdatingPush(false)
    }
  }

  useEffect(()=>{
    const previous=document.activeElement,overflow=document.body.style.overflow
    const panel=previous?.closest('.journal-dropdown-panel')
    const returnTo=panel?document.querySelector(`[aria-controls="${panel.id}"]`):previous
    document.body.style.overflow='hidden'
    const buttons=()=>[...pushConfirmModalRef.current.querySelectorAll('button:not(:disabled)')]
    const frame=requestAnimationFrame(()=>buttons()[0]?.focus())
    const key=e=>{
      if(e.key==='Escape'){e.stopImmediatePropagation();if(!busyRef.current)playPushConfirmExit()}
      if(e.key==='Tab'){
        const all=buttons();if(!all.length){e.preventDefault();return}
        if(!all.includes(document.activeElement)||e.shiftKey&&document.activeElement===all[0]||!e.shiftKey&&document.activeElement===all.at(-1)){
          e.preventDefault();(e.shiftKey?all.at(-1):all[0]).focus()
        }
      }
    }
    window.addEventListener('keydown',key)
    return()=>{cancelAnimationFrame(frame);document.body.style.overflow=overflow;window.removeEventListener('keydown',key);returnTo?.isConnected&&returnTo.focus()}
  },[])
  return createPortal((

        <div
          ref={pushConfirmOverlayRef}
          className="fixed inset-0 z-[150] flex items-center justify-center bg-zinc-950/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          onMouseDown={(event) => {
            event.stopPropagation()
            if (event.target === event.currentTarget && !isUpdatingPush) {
              playPushConfirmExit()
            }
          }}
        >
          <section ref={pushConfirmModalRef} className="w-full max-w-md border-4 border-black bg-[#fff5ee] p-5 shadow-[10px_10px_0_#ff8fab]">
            <span className="push-confirm-piece inline-flex border-2 border-black bg-[#4ecdc4] px-3 py-1 text-[10px] font-black tracking-[0.16em] shadow-[3px_3px_0_#111]">
              DAILY PUSH
            </span>
            <h3 id={titleId} className="push-confirm-piece mt-4 text-2xl font-black">
              {pendingPushState ? '开启新番推送？' : '关闭新番推送？'}
            </h3>
            <p className="push-confirm-piece mt-3 border-l-[7px] border-black bg-white px-4 py-3 text-sm font-bold leading-7 shadow-[4px_4px_0_#111]">
              {pendingPushState
                ? '开启后，标记为“在看”的新番，其当日更新信息将会在每晚 8 点推送到你的注册邮箱。是否确认开启？'
                : '关闭后，你将不再接收新番更新的邮件推送。是否确认？'}
            </p>
            {pushError&&<p role="alert" className="mt-3 text-sm font-bold text-red-800">{pushError}</p>}
            <div className="push-confirm-piece mt-6 grid grid-cols-2 gap-4">
              <button
                type="button"
                disabled={isUpdatingPush}
                onClick={playPushConfirmExit}
                className={secondaryButtonClass}
              >
                取消
              </button>
              <button
                type="button"
                disabled={isUpdatingPush}
                onClick={confirmPushChange}
                className={primaryButtonClass}
              >
                <i className={`fa-solid ${isUpdatingPush ? 'fa-spinner animate-spin' : 'fa-check'} mr-2`} />
                {isUpdatingPush ? '更新中...' : '确认'}
              </button>
            </div>
          </section>
        </div>
  ),document.body)
}
