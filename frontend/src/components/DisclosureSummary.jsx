import './Disclosure.css'

// Native details keeps keyboard activation and exposes its open state to AT.
export default function DisclosureSummary({children,marker=true}) {
  return <summary className="disclosure-summary">{marker&&<span className="disclosure-marker" aria-hidden="true"/>}<span className="disclosure-label">{children}</span></summary>
}
