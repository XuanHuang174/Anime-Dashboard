import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import MemphisDropdown from './MemphisDropdown.jsx'
import PushNotificationSwitch from './PushNotificationSwitch.jsx'
import JournalDataTransfer from './JournalDataTransfer.jsx'
import PublicJournalShareButton from './PublicJournalShareButton.jsx'

export default function JournalHeaderActions({ isPreviewMode, onReturnHome, onTogglePreview, onImportBangumi,
  onRecordsImported, onFindResources, onExportCsv, csvDisabled, csvCount, publicStatus, onStatusChange, showToast, onReviewIdentity, onCleanTags, cleanupDisabled, onRatingPreferences, pushEnabled, onPushToggle, canManageHomepage, onHomeEditorial }) {
  const [mobile, setMobile] = useState(() => window.innerWidth < 768)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [activeMenu, setActiveMenu] = useState('')
  const owner = useId()
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)')
    const update = () => { setMobile(query.matches); setMobileOpen(false); setActiveMenu('') }
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  useEffect(() => { setMobileOpen(false); setActiveMenu('') }, [isPreviewMode])
  const close = () => { setActiveMenu(''); setMobileOpen(false) }
  const run = (action) => () => { close(); action?.() }
  const csvButton = <button type="button" className="journal-menu-item journal-menu-item--yellow"
    disabled={csvDisabled} onClick={run(onExportCsv)}>📊 导出当前作品 (CSV)<small>当前筛选列表 · {csvCount} 条</small></button>
  const ratingButton = <button type="button" className="journal-menu-item" disabled={!onRatingPreferences} onClick={run(onRatingPreferences)}>★ 评分样式与统计<small>个人档位、星级、配色与统计口径</small></button>
  return <JournalDataTransfer theme="memphis" onImported={onRecordsImported} showToast={showToast}
    renderActions={({ onExport, onImport, isExporting, isImporting }) => (
      <PublicJournalShareButton publicStatus={publicStatus} onStatusChange={onStatusChange} showToast={showToast}
        renderTrigger={(shareButton) => {
          const actions = <div className={`journal-toolbar__items${isPreviewMode ? ' journal-toolbar__items--preview' : ''}`}>
            <button type="button" className="dashboard-arcade-button dashboard-return-home-cta bg-white"
              onClick={run(onReturnHome)}>← 返回首页</button>
            <MemphisDropdown label={isPreviewMode?"🛠 更多功能":"⚙ 个性化与功能"} className="bg-[#ff8fab]" open={activeMenu==='personal'} onOpenChange={value=>setActiveMenu(value?'personal':'')} owner={owner} inline={mobile}>
              {isPreviewMode&&<>
                <Link className="journal-menu-item" to="/featured" onClick={close}><i className="fa-solid fa-medal" aria-hidden="true"/> 浏览精选专栏</Link>
                <Link className="journal-menu-item journal-menu-item--pink" to="/universe" onClick={close}><i className="fa-solid fa-earth-asia" aria-hidden="true"/> 番剧共创宇宙</Link>
                {csvButton}
              </>}
              {ratingButton}
              <div className="journal-menu-item journal-menu-notification"><div><span>新番推送通知</span><small>{typeof pushEnabled!=='boolean'?'读取中':pushEnabled?'已开启':'已关闭'}</small></div><PushNotificationSwitch enabled={pushEnabled} disabled={typeof pushEnabled!=='boolean'||!onPushToggle} onClick={run(onPushToggle)}/></div>
              <div className={`journal-menu-share${isPreviewMode?' journal-menu-share--preview':''}`} onClick={close}>{shareButton}</div>
            </MemphisDropdown>
            {!isPreviewMode&&<MemphisDropdown label="📦 数据管理" className="bg-[#ffe66d]"
              open={activeMenu === 'data'} onOpenChange={(value) => setActiveMenu(value ? 'data' : '')} owner={owner} inline={mobile}>
              <button type="button" className="journal-menu-item" disabled={isExporting || isImporting}
                onClick={run(onExport)}>{isExporting ? '正在导出…' : '📤 导出数据 (JSON)'}</button>
              <button type="button" className="journal-menu-item journal-menu-item--pink" disabled={isExporting || isImporting}
                onClick={run(onImportBangumi ? () => onImportBangumi('json') : onImport)}>📥 恢复手账数据（JSON）<small>从备份恢复手账，先预览变化，再确认恢复。</small></button>
              <button type="button" className="journal-menu-item" onClick={run(onReviewIdentity)}><i className="fa-solid fa-link" aria-hidden="true" /> 核对标准作品</button>{csvButton}
              <button type="button" className="journal-menu-item" disabled={!onCleanTags || cleanupDisabled} onClick={run(onCleanTags)}>🧹 整理作品标签<small>先预览再应用 · 保留个人标记 · 可撤销</small></button>
              {canManageHomepage && <button type="button" className="journal-menu-item" onClick={run(onHomeEditorial)}><i className="fa-solid fa-book-open" aria-hidden="true" /> 首页内容编排<small>站长选页 · 公开记录 · 草稿预览与发布</small></button>}
            </MemphisDropdown>}
            <button type="button" className="dashboard-arcade-button bg-[#4ecdc4]"
              onClick={run(onFindResources)}>🧲 寻找资源</button>
            <button type="button" className={`dashboard-arcade-button journal-mode-toggle ${isPreviewMode ? 'journal-preview-edit-button' : 'bg-white'}`}
              onClick={run(onTogglePreview)}>{isPreviewMode ? '📝 编辑模式' : '👁 预览模式'}</button>
          </div>
          return <div className="journal-toolbar">
            {mobile ? <MemphisDropdown label="☰ 菜单" className="bg-[#ffe66d]" owner={owner}
              open={mobileOpen} onOpenChange={(value) => { setMobileOpen(value); if (!value) setActiveMenu('') }}>{actions}</MemphisDropdown> : actions}
          </div>
        }} />
    )} />
}
