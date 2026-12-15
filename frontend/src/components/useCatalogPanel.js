import { useLayoutEffect, useRef } from 'react'

export default function useCatalogPanel() {
  const panel = useRef(null)
  useLayoutEffect(() => {
    const node = panel.current
    const media = matchMedia('(max-width: 700px)')
    const show = () => {
      if (node.open) node.close()
      if (media.matches) node.showModal()
      else node.show()
    }
    show()
    media.addEventListener('change', show)
    return () => {
      media.removeEventListener('change', show)
      node.close()
    }
  }, [])
  return panel
}
