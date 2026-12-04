const pages = new Map()
let current = null
const safePath = path => typeof path === 'string' && /^\/(?!\/)/.test(path) && !/[\\\u0000-\u001f\u007f]/.test(path) && !/^\/(?:login|admin-login)(?:\/|$)/.test(path)
export function recordPublicLocation(location) {
  const prior = current
  let page = pages.get(location.key)
  if (!page) {
    page = { path: location.pathname + location.search + location.hash, y: 0,
      from: prior?.pathname === location.pathname ? prior.from : prior && prior.key !== location.key && safePath(prior.path) ? prior.key : null,
      index: location.index,
      pathname: location.pathname, values: {} }
    pages.set(location.key, page)
    if (pages.size > 40) pages.delete(pages.keys().next().value)
  }
  current = { key: location.key, ...page }
  return page
}
export function savePublicPosition(key, y) { const page = pages.get(key); if (page) page.y = Math.max(0, y) }
export const publicPosition = key => pages.get(key)
export function publicReturnTarget(key) {
  const from = pages.get(pages.get(key)?.from)
  const current=pages.get(key)
  return from && safePath(from.path) ? { path: from.path, label: '返回上一页',
    delta:Number.isInteger(from.index)&&Number.isInteger(current.index)&&from.index<current.index ? from.index-current.index : null }
    : { path: '/', label: '返回上一页', delta:null }
}
export const readPublicValue = (key, name) => pages.get(key)?.values[name]
export function writePublicValue(key, name, value) { const page=pages.get(key); if(page)page.values[name]=value }
