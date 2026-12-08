import '../../styles/recommendations-polish.css'

export default function RecommendationDetailSkeleton({refreshing=false}) {
  return <section className="rec-detail-skeleton" aria-busy="true" aria-label="正在读取作品详情">
    <p role="status">{refreshing?'正在重新核对作品详情与本人状态…':'正在读取作品详情…'}</p>
    <div className="rec-detail-skeleton-grid" aria-hidden="true"><div className="rec-detail-skeleton-poster"/><div><i/><i/><i className="is-short"/><div className="rec-detail-skeleton-tags"><b/><b/><b/></div><i/><i/><i/><i className="is-short"/></div></div>
    <div className="rec-detail-skeleton-actions" aria-hidden="true"><b/><b/><b/></div>
  </section>
}
