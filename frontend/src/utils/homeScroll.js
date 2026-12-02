// Public reading coordinates only; no records, tokens or personal responses.
const positions = new Map()
const pending = new Set()
let lastPosition = null
export const homePosition = key => positions.get(key)
export const lastHomePosition = () => lastPosition
export const beginHomeRestore = key => pending.add(key)
export const endHomeRestore = key => pending.delete(key)
export function rememberHome(key, section) {
  if (pending.has(key)) return
  const headings = [...document.querySelectorAll('.public-home-page section[aria-labelledby]')].map(element => document.getElementById(element.getAttribute('aria-labelledby'))).filter(Boolean)
  const anchor = section ? document.getElementById(section.getAttribute('aria-labelledby')) : headings.filter(heading => heading.getBoundingClientRect().top <= 120).at(-1)
  const position = { y: window.scrollY, anchor: anchor?.id || '', offset: anchor?.getBoundingClientRect().top || 0 }
  positions.delete(key); positions.set(key, position); lastPosition = position
  if (positions.size > 12) positions.delete(positions.keys().next().value)
}
