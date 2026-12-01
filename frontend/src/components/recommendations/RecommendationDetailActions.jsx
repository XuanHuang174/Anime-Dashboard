import { RecommendationActions } from './RecommendationCard.jsx'

// Resources render in the parent dialog's sibling slot, not inside the synopsis.
export default function RecommendationDetailActions({ item, resourceOpen, onResourceOpen, onResourceClose,
  onClose, onWant, operation, onIdentity, resourceTriggerRef, writeBlocked, onSimilar }) {
  return <>
    <div className="rec-detail-actions">
      <div className="rec-detail-discovery-actions">
      <button ref={resourceTriggerRef} type="button" className="rec-button rec-resource-trigger" aria-expanded={resourceOpen}
        aria-controls="rec-resource-panel" onClick={resourceOpen ? onResourceClose : onResourceOpen}>🧲 寻找资源</button>
      {onSimilar && <button type="button" className="rec-button" onClick={() => onSimilar(item)}>以这部找相似</button>}
      </div>
      <div className="rec-detail-journal-actions"><RecommendationActions item={item} detail detailLabel="关闭详情" onDetail={onClose}
        onWant={onWant} operation={operation} onIdentity={onIdentity} writeBlocked={writeBlocked} /></div>
    </div>
  </>
}
