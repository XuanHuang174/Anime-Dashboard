const leases = new WeakMap()

// Change only the public navigation. Detail GSAP timelines are untouched.
export function concealPublicNavigation(document) {
  const nav = document.querySelector('.public-site-nav')
  if (!nav) return () => {}
  let lease = leases.get(nav)
  if (!lease) {
    lease = { count: 0, inert: nav.inert, aria: nav.getAttribute('aria-hidden') }
    leases.set(nav, lease)
  }
  lease.count++
  nav.setAttribute('data-detail-concealed', 'true')
  nav.setAttribute('aria-hidden', 'true')
  nav.inert = true
  let released = false
  return () => {
    if (released) return
    released = true
    if (--lease.count) return
    nav.removeAttribute('data-detail-concealed')
    nav.inert = lease.inert
    if (lease.aria === null) nav.removeAttribute('aria-hidden')
    else nav.setAttribute('aria-hidden', lease.aria)
    leases.delete(nav)
  }
}
