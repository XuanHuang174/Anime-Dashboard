export default function HomeBoardSkeleton({ label, ranking = false }) {
  return <>
    <div className="hb-list hb-skeleton" role="status" aria-label={label}>
      {[0, 1, 2].map(index => <div key={index} aria-hidden="true">
        <b /><span><strong /><small /></span><i />
      </div>)}
    </div>
    {ranking && <div className="hr-source hb-source-placeholder" aria-hidden="true" />}
  </>
}
