export default function CreatorFollowRestoreImpact({impact}) {
  if (!impact) return null
  return <p className="import-impact" aria-label="创作者关注恢复影响">
    {impact.mode === 'preserve'
      ? `创作者关注：旧文件未包含此项，保留现有 ${impact.preserved} 项。`
      : `创作者关注：以文件内 ${impact.incoming} 项为准；新增 ${impact.added} 项、修改备注或置顶 ${impact.changed} 项、取消关注 ${impact.removed} 项。`}
    私人备注与置顶随关注一起处理，不修改公开档案。
    {impact.mode==='replace'&&<> 恢复后从当前发布位置开始，不重放历史关注动态。{typeof impact.notifications_enabled==='boolean'?`站内关注提醒将${impact.notifications_enabled?'开启':'关闭'}。`:'通知设置保留当前值。'}</>}
  </p>
}
