export default function CreatorFollowRestoreImpact({impact}) {
  if (!impact) return null
  return <p className="import-impact" aria-label="创作者关注恢复影响">
    {impact.mode === 'preserve'
      ? `创作者关注：旧文件未包含此项，保留现有 ${impact.preserved} 项。`
      : `创作者关注：以文件内 ${impact.incoming} 项为准；新增 ${impact.added} 项、修改备注或置顶 ${impact.changed} 项、取消关注 ${impact.removed} 项。`}
    私人备注与置顶随关注一起处理，不修改公开档案。
  </p>
}
