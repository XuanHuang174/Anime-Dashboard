// Shared by the profile panel and journal menus. The row itself is not an action.
export default function PushNotificationSwitch({enabled,disabled=false,onClick}) {
  return <button type="button" role="switch" aria-checked={Boolean(enabled)} aria-label="新番推送通知" disabled={disabled} onClick={onClick}
    className={`relative h-9 w-16 shrink-0 border-[3px] border-black shadow-[4px_4px_0_#111] transition-none disabled:cursor-wait disabled:opacity-50 ${enabled?'bg-[#4ecdc4]':'bg-zinc-300'}`}>
    <span className={`absolute top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center border-2 border-black bg-white text-[10px] transition-transform ${enabled?'translate-x-[33px]':'translate-x-1'}`}>
      <i className={`fa-solid ${enabled?'fa-bell':'fa-bell-slash'}`} aria-hidden="true"/>
    </span>
  </button>
}
