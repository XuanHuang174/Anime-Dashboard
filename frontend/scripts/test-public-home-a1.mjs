// Actual AppRouter, components and login flow. All API data is synthetic;
// writes are intercepted and no deployed backend is contacted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = process.env.PUBLIC_HOME_TEST_URL || 'http://127.0.0.1:5194'
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
const output = new URL('../../.tools/round2-a1-qa/', import.meta.url)
await mkdir(output, { recursive: true })
const token = 'synthetic.' + Buffer.from(JSON.stringify({ user_id: 41001 })).toString('base64url') + '.fixture'
const records = [
  { id: 71, anime: { id: 901, chinese_title: 'A1 合成公开作品', japanese_title: 'Synthetic A1', airing_period: '2026-10', base_tags: ['日常'], poster_url: '' }, personal_score: '9.2', watch_status: 'completed', watch_status_display: '看过', watched_eps: 12, total_eps: 12, review: '仅供本机验收的公开感想。', custom_tags: [] },
  { id: 72, anime: { id: 902, chinese_title: 'A1 合成奇幻作品', japanese_title: 'Synthetic Fantasy', airing_period: '2020-7', base_tags: ['奇幻'], poster_url: '' }, personal_score: '8.8', watch_status: 'watching', watch_status_display: '在看', watched_eps: 3, total_eps: 12, review: '', custom_tags: [] },
]
const report = { checks: [], errors: [] }
const check = (name, value) => { assert.ok(value, name); report.checks.push(name) }
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
const calls = []
let profileUnauthorized = false
let failArtwork = false
let failLocalArtwork = false
const artworkManifest = JSON.parse(await readFile(new URL('../src/data/siteArtwork.json', import.meta.url), 'utf8'))
const artworkFiles = Object.values(artworkManifest).flatMap(image => image.variants)

await context.route('**/*', async route => {
  const url = new URL(route.request().url())
  const artwork = artworkFiles.find(image => image.src === url.href || image.fallback === url.pathname)
  if (artwork) {
    if (url.hostname === 'media.xh-anime.com' && failArtwork || url.origin === origin && failLocalArtwork) return route.abort()
    return route.fulfill({ contentType: 'image/webp', body: await readFile(new URL('../public' + artwork.fallback, import.meta.url)) })
  }
  if (!url.pathname.startsWith('/api/') && url.origin !== origin) {
    return ['cdn.tailwindcss.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)
      ? route.continue() : route.abort()
  }
  if (!url.pathname.startsWith('/api/')) return route.continue()
  const path = url.pathname.slice(5)
  calls.push({ path, method: route.request().method(), query: url.search })
  let data = { count: 0, results: [], next: null, previous: null }, status = 200
  if (path === 'token/') data = { access: token, refresh: 'synthetic-refresh' }
  else if (path === 'token/refresh/') { status = 401; data = { detail: '合成过期会话' } }
  else if (path === 'user/profile/') {
    status = profileUnauthorized ? 401 : 200
    data = profileUnauthorized ? { detail: '合成过期会话' } : { id: 41001, username: 'SyntheticUser', nickname: '合成用户', journal_title: 'A1 合成手账', journal_subtitle: '本机合成数据', public_status: 'private' }
  } else if (path === 'showcase-profile/') data = { username: 'SyntheticOwner', nickname: '合成主理人' }
  else if (path === 'public-journal/users/' && url.searchParams.get('search') === 'SyntheticOwner') data = { count: 1, next: null, results: [{ username: 'SyntheticOwner', nickname: '合成公开用户' }] }
  else if (path.endsWith('/stats/')) data = {}
  else if (path.endsWith('/filter-options/')) data = { tags: ['日常', '奇幻'], years: ['2026', '2020'], quick_filters: [] }
  else if (['showcase/', 'records/', 'public-journal/users/SyntheticOwner/records/'].includes(path)) {
    let results = records
    if (url.searchParams.get('search')) results = results.filter(row => row.anime.chinese_title.includes(url.searchParams.get('search')))
    data = { count: results.length, results, next: null, previous: null }
  } else if (path === 'public-journal/users/SyntheticOwner/') data = { username: 'SyntheticOwner', nickname: '合成公开用户', journal_title: 'A1 合成公开手账' }
  else if (path.startsWith('recommendations/')) { status = 503; data = { detail: '合成推荐暂不可用' } }
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
})

const page = await context.newPage()
page.setDefaultTimeout(18000)
page.on('pageerror', error => report.errors.push(error.message))
try {
  await page.goto(origin + '/')
  await page.locator('#home-title').waitFor()
  check('anonymous-home-loads-without-any-private-or-catalog-reads', !calls.some(call => /^(user\/|records\/|showcase\/|recommendations\/)/.test(call.path)))
  check('public-navigation-has-four-working-primary-entries', await page.getByRole('navigation', { name: '网站导航' }).getByRole('link').count() === 4)
  await page.locator('.public-home-character').evaluate(image => image.decode())
  check('home-artwork-is-responsive-r2-and-high-priority', await page.locator('.public-home-character').evaluate(image => image.currentSrc.startsWith('https://media.xh-anime.com/site-artwork/koisinu/') && image.srcset.includes('480w') && image.fetchPriority === 'high'))
  await page.getByRole('link', { name: '发现动画', exact: true }).click()
  await page.waitForURL(origin + '/#explore')
  check('discovery-navigation-points-to-real-home-section', await page.locator('#explore').isVisible())

  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    check(`home-no-horizontal-overflow-${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    check(`home-title-paper-stays-inside-hero-${width}`, await page.locator('.public-home-blackline').evaluate(line => {
      const title = line.getBoundingClientRect(), hero = line.closest('.public-home-hero').getBoundingClientRect()
      return title.left >= hero.left && title.right <= hero.right
    }))
    check(`home-ticket-does-not-cover-primary-action-${width}`, await page.locator('.public-home-hero-copy .public-home-action').evaluate(link => link.getBoundingClientRect().bottom < document.querySelector('.public-home-personal').getBoundingClientRect().top))
    await page.screenshot({ path: fileURLToPath(new URL(`home-${width}.png`, output)), fullPage: true })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('link', { name: '翻看主理人手账', exact: true }).click()
  await page.waitForURL(origin + '/showcase')
  await page.locator('.memphis-anime-list').waitFor()
  await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).first().waitFor()
  check('showcase-migration-retains-real-public-records', await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).count() > 0)
  await page.locator('.memphis-anime-list').getByRole('button', { name: /详情$/ }).first().click()
  await page.locator('#detailModal').waitFor()
  await page.locator('#detailModal').getByRole('button', { name: /个人评价/ }).click()
  check('showcase-detail-retains-public-review', await page.locator('#detailModal').getByRole('textbox', { name: '个人评价', exact: true }).inputValue() === '仅供本机验收的公开感想。')
  await page.evaluate(() => window.scrollTo(0, 0))
  check('public-navigation-remains-behind-open-detail', await page.evaluate(() => Boolean(document.elementFromPoint(20, 20)?.closest('#detailModal'))))
  await page.locator('#detailModal').getByRole('button', { name: /关闭/ }).last().click()
  await page.locator('input[placeholder*="输入番剧"]').fill('奇幻')
  check('showcase-existing-client-filter-still-works', await page.locator('.memphis-anime-list').getByText('A1 合成奇幻作品', { exact: false }).count() > 0)
  await page.reload()
  await page.locator('.memphis-anime-list').waitFor()
  check('showcase-deep-link-refresh-works', new URL(page.url()).pathname === '/showcase')
  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '首页', exact: true }).click()
  await page.goBack()
  await page.waitForURL(origin + '/showcase')
  await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).first().waitFor()
  check('browser-back-restores-showcase-route', new URL(page.url()).pathname === '/showcase')
  await page.goForward()
  await page.locator('#home-title').waitFor()

  for (const title of ['从一部找相似', '按题材翻一翻', '人物与制作', '为我推荐']) {
    await page.getByRole('link', { name: new RegExp(title) }).click()
    await page.waitForURL(origin + '/login')
    check(`discovery-entry-keeps-login-boundary-${title}`, new URL(page.url()).pathname === '/login')
    await page.goBack()
    await page.locator('#home-title').waitFor()
  }

  await page.goto(origin + '/dashboard?view=plans#queue')
  await page.waitForURL(origin + '/login')
  await page.locator('input[autocomplete="username"]').fill('synthetic-user')
  await page.locator('input[autocomplete="current-password"]').fill('synthetic-password')
  await page.getByRole('button', { name: /进入我的手账房/ }).click()
  await page.waitForURL(origin + '/dashboard?view=plans#queue')
  await page.locator('.dashboard-return-home-cta').waitFor()
  check('login-restores-query-and-hash', new URL(page.url()).search === '?view=plans' && new URL(page.url()).hash === '#queue')
  await page.locator('.dashboard-return-home-cta').click()
  await page.waitForURL(origin + '/')
  await page.getByRole('link', { name: /回到我的手账/ }).waitFor()
  check('return-home-keeps-login-and-does-not-open-logout-dialog', await page.evaluate(() => Boolean(localStorage.getItem('anime_journal_access_token'))) && await page.locator('#logoutConfirmTitle').count() === 0)

  const profileReads = () => calls.filter(call => call.path === 'user/profile/').length
  const before = profileReads()
  await page.getByRole('link', { name: '翻看主理人手账', exact: true }).click()
  await page.locator('.memphis-anime-list').waitFor()
  await page.getByRole('link', { name: '精选专栏', exact: true }).last().click()
  await page.waitForURL(origin + '/featured')
  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '手账广场', exact: true }).click()
  await page.waitForURL(origin + '/universe')
  await page.locator('.universe-pop-art img').evaluate(image => image.decode())
  check('universe-uses-distinct-new-r2-artwork', await page.locator('.universe-pop-art img').evaluate(image => image.currentSrc.includes('/site-artwork/iroha-kaguya/') && image.complete && image.naturalWidth > 0))
  await page.screenshot({ path: fileURLToPath(new URL('universe-new-artwork.png', output)), fullPage: true })
  check('public-pages-share-one-session-probe', profileReads() === before)
  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '首页', exact: true }).click()
  check('return-home-has-no-hidden-content-gate', await page.locator('#home-title').evaluate(element => getComputedStyle(element.closest('.public-home-hero')).opacity === '1'))

  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '我的手账', exact: true }).click()
  await page.locator('.dashboard-return-home-cta').waitFor()
  await page.locator('.memphis-dashboard button[aria-haspopup="menu"]:visible').first().click()
  await page.getByRole('menuitem', { name: /退出登录/ }).click()
  await page.locator('#logoutConfirmTitle').waitFor()
  check('explicit-logout-still-requires-confirmation', await page.evaluate(() => Boolean(localStorage.getItem('anime_journal_access_token'))))
  await page.getByRole('button', { name: '确认退出', exact: true }).click()
  await page.waitForURL(origin + '/login')
  check('explicit-logout-clears-session', await page.evaluate(() => !localStorage.getItem('anime_journal_access_token') && !localStorage.getItem('anime_journal_refresh_token')))

  profileUnauthorized = true
  await page.evaluate(value => { localStorage.setItem('anime_journal_access_token', value); localStorage.setItem('anime_journal_refresh_token', 'synthetic-refresh') }, token)
  await page.goto(origin + '/')
  await page.getByRole('link', { name: /开始我的手账/ }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.public-home-personal')?.getAttribute('aria-busy') || document.querySelector('.public-home-personal').getAttribute('aria-busy') === 'false')
  check('expired-login-does-not-redirect-public-home', new URL(page.url()).pathname === '/')
  await page.goto(origin + '/shared/SyntheticOwner')
  await page.getByRole('heading', { name: /合成公开用户 的番剧汇总/ }).waitFor()
  check('legacy-shared-journal-route-remains-public', new URL(page.url()).pathname === '/shared/SyntheticOwner')

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // A fresh document is required here: returning routes intentionally skip the
  // full entrance. Test actual animation, not an empty selector or old session.
  await page.goto(origin + '/')
  await page.waitForTimeout(1100)
  check('gsap-entrance-clears-temporary-styles', await page.locator('[data-home-motion]').evaluateAll(elements => elements.length > 10 && elements.every(element => !element.style.opacity && !element.style.transform)))
  await page.getByRole('link', { name: '翻看主理人手账', exact: true }).click()
  await page.waitForURL(origin + '/showcase')
  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '首页', exact: true }).click()
  check('route-return-does-not-replay-hero-entrance', await page.locator('.public-home-art-scene').evaluate(element => !element.style.transform && !element.style.opacity))
  await page.waitForTimeout(250)
  check('short-return-clears-ticket-inline-styles', await page.locator('.public-home-personal').evaluate(element => !element.style.opacity && !element.style.transform))
  failArtwork = true
  await page.reload()
  await page.waitForFunction(() => document.querySelector('.public-home-character')?.currentSrc.includes('/artwork/'))
  await page.locator('.public-home-character').evaluate(image => image.decode())
  check('r2-image-failure-uses-available-local-fallback', await page.locator('.public-home-character').evaluate(image => image.currentSrc.startsWith(location.origin) && image.naturalWidth > 0))
  failLocalArtwork = true
  await page.reload()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.public-home-character')).visibility === 'hidden')
  check('both-image-failures-keep-content-and-links-usable', await page.getByRole('link', { name: '翻看主理人手账', exact: true }).isVisible() && await page.locator('.public-home-ring').isVisible())
  await page.emulateMedia({ reducedMotion: 'reduce' })
  failArtwork = false
  failLocalArtwork = false
  await page.reload()
  check('reduced-motion-starts-with-visible-unanimated-content', await page.locator('[data-home-motion]').evaluateAll(elements => elements.length > 10 && elements.every(element => !element.style.opacity && !element.style.transform)))
  check('no-browser-runtime-errors', report.errors.length === 0)
  console.log(JSON.stringify({ result: 'passed', checks: report.checks.length }))
} catch (error) {
  report.failure = error.message
  report.calls = calls
  report.dom = await page.evaluate(() => ({publicLayouts:document.querySelectorAll('.public-site-nav').length,showcases:document.querySelectorAll('.memphis-public').length,pathname:location.pathname})).catch(() => null)
  report.accessibility = await page.locator('body').ariaSnapshot().catch(() => '')
  await page.screenshot({ path: fileURLToPath(new URL('failure.png', output)), fullPage: true }).catch(() => {})
  throw error
} finally {
  await writeFile(new URL('report.json', output), JSON.stringify(report, null, 2))
  await browser.close()
}
