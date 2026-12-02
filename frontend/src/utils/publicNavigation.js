export const HOME_PATH = '/'
export const SHOWCASE_PATH = '/showcase'
export const EXPLORE_PATH = '/#explore'

// Keep the whole in-app destination without accepting an external URL.
export function loginDestination(from) {
  const pathname = from?.pathname
  if (typeof pathname !== 'string' || !pathname.startsWith('/')
    || pathname.startsWith('//') || /[\\?#\u0000-\u001f\u007f]/.test(pathname)
    || /^\/(?:login|admin-login)(?:\/|$)/.test(pathname)) {
    return { pathname: '/dashboard', search: '', hash: '' }
  }
  const part = (value, prefix) => typeof value === 'string'
    && value.startsWith(prefix) && !/[\u0000-\u001f\u007f]/.test(value) ? value : ''
  return { pathname, search: part(from.search, '?'), hash: part(from.hash, '#') }
}
