// Prefetch code only; never fetch an authenticated API or cache user data.
export const publicRouteModules={
  '/feedback':()=>import('../pages/SiteFeedback.jsx'),
  '/pick':()=>import('../pages/QuickPick.jsx'),
  '/discover':()=>import('../pages/Discover.jsx'),
  '/season':()=>import('../pages/Season.jsx'),
  '/rankings':()=>import('../pages/Rankings.jsx'),
}
const pending=new Map()
export function prefetchPublicRoute(pathname) {
  if(!Object.hasOwn(publicRouteModules,pathname)||pending.has(pathname))return
  if(navigator.connection?.saveData||/^(slow-)?2g$/.test(navigator.connection?.effectiveType||''))return
  pending.set(pathname,publicRouteModules[pathname]().catch(()=>pending.delete(pathname)))
}
