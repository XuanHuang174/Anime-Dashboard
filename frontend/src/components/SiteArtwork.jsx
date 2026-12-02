import { useState } from 'react'
import siteArtwork from '../data/siteArtwork.json'

// Responsive R2 assets and byte-identical local fallbacks share one manifest.
// Both failures leave the decorative stage intact, without a broken image icon.
export default function SiteArtwork({ artwork, sizes, ...props }) {
  const image = siteArtwork[artwork]
  const [failure, setFailure] = useState(0)
  const variants = image.variants
  const field = failure ? 'fallback' : 'src'
  return <img {...props} width={image.width} height={image.height}
    src={variants[1][field]} srcSet={variants.map(variant => `${variant[field]} ${variant.width}w`).join(', ')}
    sizes={sizes} decoding="async" style={failure > 1 ? { visibility: 'hidden' } : undefined}
    onError={() => setFailure(value => Math.min(2, value + 1))} />
}
