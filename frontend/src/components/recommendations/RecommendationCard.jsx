import { useEffect, useState } from 'react'
import { getRecommendationCover } from '../../utils/recommendations.js'
import { wantButtonState } from '../../utils/recommendationWant.js'
import RecommendationEvidence from './RecommendationEvidence.jsx'
import { RecommendationPublicScore } from './RecommendationScore.jsx'
import RecommendationFeedbackMenu from './RecommendationFeedbackMenu.jsx'
import ExplorationTagChips from './ExplorationTagChips.jsx'
import { SeriesBadges } from './SeriesExploration.jsx'
import { openCardDetail } from '../../utils/recommendationCardInteraction.js'
import RecommendationPlanEntry from './RecommendationPlanEntry.jsx'
import RecommendationCurationEntry from './RecommendationCurationEntry.jsx'

export function RecommendationCover({ item, priority = false, onDetail, disabled = false }) {
  const safeSrc = item.contentRating === 'adult' ? '' : getRecommendationCover(item.coverUrl)
  const [failedSrc, setFailedSrc] = useState(null)
  useEffect(() => setFailedSrc(null), [safeSrc])
  const Tag = onDetail ? 'button' : 'div'
  return (
    <Tag className={`rec-cover${onDetail ? ' rec-cover-button' : ''}`} {...(onDetail ? { type: 'button', disabled, onClick: () => onDetail(item), 'aria-label': `打开${item.title}详情` } : {})}>
      {safeSrc && failedSrc !== safeSrc
        ? <img src={safeSrc} alt={`${item.title}封面`} loading={priority ? 'eager' : 'lazy'} decoding="async"
          onError={() => setFailedSrc(safeSrc)} />
        : <div className="rec-cover-placeholder" role="img" aria-label={`${item.title}暂无托管封面`}>
          <span className="rec-cover-symbol" aria-hidden="true">✦</span>
          <span>STORY TO BE FOUND</span><strong>故事还在，<br />心动不缺席。</strong><small>暂无托管封面</small>
        </div>}
    </Tag>
  )
}

export function RecommendationMeta({ item }) {
  return <p className="rec-meta"><span>{item.year || '年份未知'}</span><span>{item.type || '类型未知'}</span>
    <RecommendationPublicScore score={item.score} />{item.contentRating === 'adult' && <span>NSFW</span>}</p>
}

export function RecommendationActions({ item, onDetail, detailLabel = '查看详情', onWant, operation, onIdentity, writeBlocked = false, detailDisabled = false, detail = false }) {
  const button = wantButtonState(item, operation)
  const close = <button type="button" className="rec-button rec-button--primary" disabled={detailDisabled} onClick={() => onDetail(item)}
      aria-label={detailLabel === '查看详情' ? `查看${item.title}详情` : detailLabel}>{detailLabel} <span aria-hidden="true">↗</span></button>
  const want = <button type="button" className="rec-button" disabled={writeBlocked || button.disabled || (!onWant && !button.confirm)}
      onClick={() => button.confirm ? onIdentity?.() : onWant?.(item)}
      aria-label={`${item.title}：${button.label}`}>
      {button.label}
    </button>
  const plan = <RecommendationPlanEntry item={item} disabled={writeBlocked || operation?.status === 'adding'} />
  const curation = <RecommendationCurationEntry item={item} disabled={writeBlocked || operation?.status === 'adding'} />
  return <><div className="rec-card-actions">
    {detail ? <>{curation}{plan}{want}{close}</> : <>{close}{want}{plan}{curation}</>}
  </div>{operation?.error && <p className="rec-inline-error rec-want-error" role="alert">{operation.error.message}</p>}
  {operation?.syncWarning && <p className="rec-muted" role="status">{operation.syncWarning}</p>}</>
}

export default function RecommendationCard({ item, hero = false, onDetail, onWant, operation, onIdentity, onReload,
  onHide, feedbackOperation, feedbackDisabled, onFeedbackReload, browseUnavailable = false, EvidenceComponent = RecommendationEvidence }) {
  return <article className={`rec-card ${hero ? 'rec-card--hero' : ''}`} data-rec-motion-id={item.bangumiId}
    onClick={event => openCardDetail(event, item, onDetail, browseUnavailable)}>
    <RecommendationCover item={item} priority={hero} onDetail={onDetail} disabled={browseUnavailable} />
    <div className="rec-card-body">
      {hero && <span className="rec-eyebrow"><span className="rec-sticker">本批首推</span></span>}
      <div className="rec-card-title-row"><h3 className="rec-card-title" title={item.title}><button type="button" className="rec-title-button" disabled={browseUnavailable} onClick={() => onDetail(item)}>{item.title}</button></h3>
        {onHide && <RecommendationFeedbackMenu item={item} onHide={onHide} operation={feedbackOperation}
          disabled={browseUnavailable || feedbackDisabled || operation?.status === 'adding'} onReload={onFeedbackReload} />}</div>
      <RecommendationMeta item={item} />
      <SeriesBadges item={item} />
      <EvidenceComponent item={item} onReload={onReload} />
      {hero && item.synopsis && <p className="rec-hero-synopsis">{item.synopsis}</p>}
      <ExplorationTagChips tags={item.tags?.slice(0, 2)} />
      <RecommendationActions item={item} onDetail={onDetail} onWant={onWant} operation={operation} onIdentity={onIdentity}
        detailDisabled={browseUnavailable} writeBlocked={browseUnavailable || feedbackOperation?.status === 'saving' || feedbackOperation?.uncertain} />
    </div>
  </article>
}
