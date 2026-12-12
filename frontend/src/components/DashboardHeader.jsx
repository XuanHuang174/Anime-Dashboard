import { useEffect, useRef, useState } from 'react'
import api from '../api/api.js'
import AccountDeletionModal from './AccountDeletionModal.jsx'
import JournalHeaderActions from './JournalHeaderActions.jsx'
import JournalRecommendationBanner from './JournalRecommendationBanner.jsx'
import ProfileModal from './ProfileModal.jsx'
import PushNotificationDialog from './PushNotificationDialog.jsx'
import useReadRecovery from '../hooks/useReadRecovery.js'
import HomeEditorialDialog from './HomeEditorialDialog.jsx'
import { isConnectionFailure } from '../api/connectionRecovery.js'

const DEFAULT_SUBTITLE = '记录每一次与动画相遇，也珍藏属于自己的追番时光。'

function DashboardHeader({
  isPreviewMode,
  onTogglePreview,
  onAddAnime,
  onImportBangumi,
  onReviewIdentity,
  onCleanTags,
  onRatingPreferences,
  cleanupDisabled,
  onReturnHome,
  onRecordsImported,
  onFindResources,
  onExportCsv,
  csvDisabled,
  csvCount = 0,
  onLogout,
  onAccountDeleted,
  onUnauthorized,
  showToast,
  isSharedJournal = false,
  sharedProfile = null,
  onReturnToUniverse,
  onExportSharedJournal,
  isSharedExporting = false,
  returnLabel = '返回共创大厅',
  workspaceNavigation,
}) {
  const menuRef = useRef(null)
  const previousPreviewModeRef = useRef(isPreviewMode)
  const [profile, setProfile] = useState(null)
  const [isHomeEditorialOpen, setIsHomeEditorialOpen] = useState(false)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false)
  const [pushTarget,setPushTarget]=useState(null)
  const [isAccountDeletionOpen, setIsAccountDeletionOpen] = useState(false)
  const [isModeTransitioning, setIsModeTransitioning] = useState(false)
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false)
  const profileRecovery = useReadRecovery()

  useEffect(() => {
    if (isSharedJournal) return undefined
    const controller = new AbortController()
    api.get('user/profile/', { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) { setProfile(response.data); profileRecovery.markReady() } })
      .catch((error) => {
        if (error.code === 'ERR_CANCELED') return
        profileRecovery.markFailed(error)
        if (isConnectionFailure(error) || error.code === 'SESSION_CHANGED') return
        if (error.response?.status === 401) {
          onUnauthorized()
          return
        }
        showToast?.('个人资料加载失败，暂时使用默认头像。', 'error')
      })
    return () => controller.abort()
  }, [isSharedJournal, profileRecovery.readVersion])

  useEffect(() => {
    if (!isMenuOpen) return undefined
    const closeOnOutsideClick = (event) => {
      if (!menuRef.current?.contains(event.target)) setIsMenuOpen(false)
    }
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setIsMenuOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutsideClick)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [isMenuOpen])

  useEffect(() => {
    if (previousPreviewModeRef.current === isPreviewMode) return undefined
    previousPreviewModeRef.current = isPreviewMode
    setIsModeTransitioning(true)
    const timer = window.setTimeout(() => setIsModeTransitioning(false), 260)
    return () => window.clearTimeout(timer)
  }, [isPreviewMode])

  const activeProfile = isSharedJournal ? sharedProfile : profile

  useEffect(() => {
    setAvatarLoadFailed(false)
  }, [activeProfile?.avatar])

  const displayName = activeProfile?.nickname?.trim()
    || activeProfile?.username
    || '手账主理人'
  const subtitle = activeProfile ? activeProfile.showcase_subtitle?.trim() || DEFAULT_SUBTITLE : '个人资料暂未读取，连接恢复后将自动更新。'

  const avatar = (sizeClass, preview = false) => (
    <span
      className={`flex shrink-0 items-center justify-center overflow-hidden border-4 border-black bg-white text-black ${preview ? 'shadow-[6px_6px_0_#4ecdc4]' : 'shadow-[4px_4px_0_#111]'} ${sizeClass}`}
    >
      {activeProfile?.avatar && !avatarLoadFailed
        ? <img src={activeProfile.avatar} alt={`${displayName}的头像`} className="h-full w-full object-cover" onError={() => setAvatarLoadFailed(true)} />
        : <i className="fa-solid fa-star text-[#ff6b6b]" />}
    </span>
  )

  const dropdownMenu = isMenuOpen && (
    <div
      role="menu"
      className="absolute left-0 top-[calc(100%+0.75rem)] z-[100] w-72 border-[3px] border-black bg-[#fff5ee] p-2 text-black shadow-[7px_7px_0_#111] animate-[viewFadeIn_0.16s_ease-out_both]"
    >
      <div className="mb-2 border-2 border-black bg-[#ffe66d] px-3 py-3 shadow-[3px_3px_0_#ff6b6b]">
        <p className="truncate text-base font-black">{displayName}</p>
        <p className="mt-1 truncate text-xs font-bold text-zinc-700">
          {profile?.email || '正在读取个人资料...'}
        </p>
      </div>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setIsMenuOpen(false)
          setIsProfileModalOpen(true)
        }}
        className="memphis-profile-menu-item flex w-full items-center gap-3 border-2 border-transparent px-3 py-2.5 text-left text-sm font-black"
      >
        <span className="flex h-8 w-8 items-center justify-center border-2 border-black bg-[#4ecdc4] shadow-[2px_2px_0_#111]">
          <i className="fa-solid fa-user-pen" />
        </span>
        设置 / 修改资料
      </button>
      <div className="my-1 border-t-2 border-black" />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setIsMenuOpen(false)
          onLogout()
        }}
        className="memphis-profile-menu-item flex w-full items-center gap-3 border-2 border-transparent px-3 py-2.5 text-left text-sm font-black"
      >
        <span className="flex h-8 w-8 items-center justify-center border-2 border-black bg-white shadow-[2px_2px_0_#111]">
          <i className="fa-solid fa-arrow-right-from-bracket" />
        </span>
        <span>
          <span className="block">退出登录</span>
          <span className="block text-[9px] font-bold text-zinc-500">保留账户和全部数据</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setIsMenuOpen(false)
          setIsAccountDeletionOpen(true)
        }}
        className="memphis-profile-menu-item mt-1 flex w-full items-center gap-3 border-2 border-transparent px-3 py-2.5 text-left text-sm font-black text-red-700"
      >
        <span className="flex h-8 w-8 items-center justify-center border-2 border-black bg-[#ff6b6b] shadow-[2px_2px_0_#111]">
          <i className="fa-solid fa-user-slash" />
        </span>
        <span>
          <span className="block">永久注销账户</span>
          <span className="block text-[9px] font-bold text-red-700">彻底删除全部私人数据</span>
        </span>
      </button>
    </div>
  )

  const actions = (
    <div
      className={isSharedJournal ? `w-full shrink-0 self-stretch md:w-auto md:self-auto ${
        isPreviewMode
          ? 'md:min-w-[360px] md:max-w-[48%]'
          : 'lg:w-[62%] lg:max-w-[760px]'
      }` : `journal-actions-area${isPreviewMode ? ' journal-preview-controls' : ''}`}
    >
      {isSharedJournal ? (
        <div className="flex flex-wrap items-center justify-end gap-4">
          <button
            type="button"
            onClick={onExportSharedJournal}
            disabled={isSharedExporting}
            className="dashboard-shared-header-action inline-flex items-center gap-2 bg-[#4ecdc4] disabled:cursor-wait disabled:opacity-60"
          >
            <i className={`fa-solid ${isSharedExporting ? 'fa-spinner animate-spin' : 'fa-file-export'}`} />
            {isSharedExporting ? '导出中' : '导出数据'}
          </button>
          <button
            type="button"
            onClick={onReturnToUniverse}
            className="dashboard-shared-header-action inline-flex items-center gap-2 bg-[#ffe66d]"
          >
            <i className="fa-solid fa-arrow-left" />
            {returnLabel}
          </button>
        </div>
      ) : (
        <div className="journal-preview-actions">
          <JournalHeaderActions pushEnabled={profile?.is_push_enabled} onPushToggle={()=>setPushTarget(!profile.is_push_enabled)} onRatingPreferences={onRatingPreferences} onReviewIdentity={onReviewIdentity} onCleanTags={onCleanTags} cleanupDisabled={cleanupDisabled} isPreviewMode={isPreviewMode} onReturnHome={onReturnHome}
            canManageHomepage={Boolean(profile?.can_manage_homepage)} onHomeEditorial={() => setIsHomeEditorialOpen(true)}
            onTogglePreview={onTogglePreview} onImportBangumi={onImportBangumi}
            onRecordsImported={onRecordsImported} onFindResources={onFindResources}
            onExportCsv={onExportCsv} csvDisabled={csvDisabled} csvCount={csvCount}
            publicStatus={profile?.public_status} onStatusChange={(nextStatus) => {
              setProfile((current) => ({ ...current, ...nextStatus }))
            }} showToast={showToast} />
          {isPreviewMode && <JournalRecommendationBanner />}
          {!isPreviewMode && (
            <div className="journal-primary-actions">
              <button type="button" data-import-trigger className="dashboard-arcade-button dashboard-add-anime-cta journal-import-cta group inline-flex items-center gap-3 bg-[#ffe66d]" onClick={()=>onImportBangumi?.('bangumi')}>
                <span className="flex h-8 w-8 items-center justify-center border-[3px] border-black bg-white text-sm shadow-[2px_2px_0_#111]"><i className="fa-solid fa-cloud-arrow-down"/></span>
                <span className="text-left leading-tight"><span className="block">导入与同步</span><span className="block text-[9px] tracking-[0.12em]">IMPORT & SYNC</span></span>
                <span className="journal-import-badge border-2 border-black bg-white px-2 py-1 text-[9px] font-black shadow-[2px_2px_0_#111]">SYNC</span>
              </button>
              <button
                type="button"
                onClick={onAddAnime}
                className="dashboard-arcade-button dashboard-add-anime-cta group inline-flex items-center gap-3 bg-[#4ecdc4]"
              >
                <span className="flex h-8 w-8 items-center justify-center border-[3px] border-black bg-white text-sm shadow-[2px_2px_0_#111] group-hover:rotate-6">
                  <i className="fa-solid fa-plus" />
                </span>
                <span className="text-left leading-tight">
                  <span className="block">添加番剧</span>
                  <span className="block text-[9px] tracking-[0.12em]">EXPAND YOUR JOURNAL</span>
                </span>
                <span className="border-2 border-black bg-[#ffe66d] px-2 py-1 text-[9px] font-black shadow-[2px_2px_0_#111]">ADD</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )

  return (
    <>
      {isPreviewMode ? (
        <header className={`dashboard-memphis-console dashboard-preview-header relative overflow-visible border-b-4 border-black bg-[#ff6b6b] text-black ${isModeTransitioning ? 'dashboard-mode-transition' : ''} ${isMenuOpen ? 'z-[80]' : 'z-10'}`}>
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage: 'linear-gradient(#111 2px, transparent 2px), linear-gradient(90deg, #111 2px, transparent 2px)',
              backgroundSize: '38px 38px',
            }}
            aria-hidden="true"
          />
          <div className="pointer-events-none absolute -right-10 -top-14 h-52 w-52 rounded-full border-[18px] border-black bg-[#4ecdc4] shadow-[8px_8px_0_#ffe66d]" aria-hidden="true">
            <i className="fa-solid fa-star absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rotate-12 text-7xl text-[#ffe66d]"></i>
          </div>

          <div className="relative z-10 mx-auto max-w-7xl px-4 pb-12 pt-9 sm:px-6 lg:px-8">
            <div className={`flex flex-col gap-7 md:flex-row md:items-center md:justify-between ${!isSharedJournal ? 'journal-personal-preview-layout' : ''}`}>
              <div className={isSharedJournal ? 'max-w-3xl' : 'journal-preview-identity'}>
                <div className="journal-identity-navigation"><span className="inline-flex -rotate-1 items-center border-[3px] border-black bg-[#ffe66d] px-3 py-1.5 text-xs font-black uppercase tracking-[0.16em] shadow-[4px_4px_0_#111]">
                  <i className="fa-solid fa-heart mr-2"></i>
                  个人手账<span className="hidden sm:inline"> / 追番记录</span>
                </span>{workspaceNavigation}</div>

                <h1
                  className="mt-5 flex items-center gap-4 text-3xl font-black tracking-[-0.04em] sm:text-5xl"
                  style={{ fontFamily: '"Arial Black", Impact, sans-serif' }}
                >
                  <span ref={menuRef} className="relative shrink-0">
                    {isSharedJournal ? (
                      <span className="block -rotate-3">
                        {avatar('h-14 w-14 text-xl sm:h-16 sm:w-16', true)}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsMenuOpen((current) => !current)}
                        className="block -rotate-3 outline-none active:translate-x-1 active:translate-y-1"
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                      >
                        {avatar('h-14 w-14 text-xl sm:h-16 sm:w-16', true)}
                      </button>
                    )}
                    {!isSharedJournal && dropdownMenu}
                  </span>
                  <span className="inline-block bg-black px-3 py-2 text-white">
                    {activeProfile ? `${displayName} 的番剧汇总` : '我的番剧手账'}
                  </span>
                </h1>

                <p className="mt-5 max-w-2xl border-l-[8px] border-black bg-white px-4 py-3 text-sm font-bold leading-6 shadow-[6px_6px_0_#111] sm:text-base">
                  {subtitle}
                </p>
              </div>

              {actions}
            </div>
          </div>
        </header>
      ) : (
        <header className={`dashboard-memphis-console relative z-40 mx-4 overflow-visible border-4 border-black bg-[#ff8fab] text-black shadow-[8px_8px_0_#111] sm:mx-6 lg:mx-auto lg:max-w-7xl ${isModeTransitioning ? 'dashboard-mode-transition' : ''}`}>
          <div className="dashboard-console-pattern pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true" />
          <div className="pointer-events-none absolute -right-10 -top-10 h-20 w-20 rotate-12 border-4 border-black bg-[#ffe66d] shadow-[5px_5px_0_#4ecdc4]" aria-hidden="true" />

          <div className="journal-personal-edit-layout relative z-10 flex flex-col justify-between gap-5 px-4 py-5 sm:px-6 lg:flex-row lg:items-center">
            <div className="min-w-0">
              <div className="journal-identity-navigation"><span className="inline-flex -rotate-1 items-center border-2 border-black bg-[#ffe66d] px-3 py-1 text-[10px] font-black uppercase tracking-[0.16em] shadow-[3px_3px_0_#111]">
                <i className="fa-solid fa-bolt mr-2" />
                个人手账<span className="hidden sm:inline"> / 追番管理</span>
              </span>{workspaceNavigation}</div>

              <div className="mt-3 flex items-center gap-3">
                <div ref={menuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsMenuOpen((current) => !current)}
                    className="group outline-none active:translate-x-1 active:translate-y-1"
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                  >
                    {avatar('h-14 w-14 text-xl sm:h-16 sm:w-16 text-2xl')}
                  </button>
                  {dropdownMenu}
                </div>

                <div className="min-w-0">
                  <h1 className="truncate text-2xl font-black tracking-tight sm:text-3xl">
                    {activeProfile ? `${displayName}的番剧手账房` : '我的番剧手账房'}
                  </h1>
                  <div className="mt-1 flex max-w-2xl items-start gap-2 text-xs font-bold leading-5 sm:text-sm">
                    <p className="line-clamp-2">{subtitle}</p>
                    <button
                      type="button"
                      onClick={() => setIsProfileModalOpen(true)}
                      className="flex h-6 w-6 shrink-0 items-center justify-center border-2 border-black bg-white text-[10px] shadow-[2px_2px_0_#111] active:translate-x-0.5 active:translate-y-0.5 active:shadow-none"
                      aria-label="修改展示副标题"
                      title="修改展示副标题"
                    >
                      <i className="fa-solid fa-pen" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {actions}
          </div>
        </header>
      )}

      {!isSharedJournal && (
        <>
          {isHomeEditorialOpen && <HomeEditorialDialog onClose={() => setIsHomeEditorialOpen(false)} />}
          {pushTarget!==null&&<PushNotificationDialog enabled={pushTarget} onClose={()=>setPushTarget(null)} onSaved={setProfile} showToast={showToast}/>}
          <ProfileModal
            isOpen={isProfileModalOpen}
            profile={profile}
            onClose={() => setIsProfileModalOpen(false)}
            onSaved={setProfile}
            showToast={showToast}
          />
          <AccountDeletionModal
            isOpen={isAccountDeletionOpen}
            profile={profile}
            onClose={() => setIsAccountDeletionOpen(false)}
            onDeleted={onAccountDeleted}
          />
        </>
      )}
    </>
  )
}

export default DashboardHeader
