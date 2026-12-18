// Run against a local Vite preview. All API calls are synthetic.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = 'http://127.0.0.1:5194'
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const errors = [], writes = []
  page.on('pageerror', e => errors.push(e.message))
  const token = 'synthetic.' + Buffer.from(JSON.stringify({ user_id: 7 })).toString('base64url') + '.fixture'
  await page.addInitScript(value => localStorage.setItem('anime_journal_access_token', value), token)
  let filled = false
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url())
    if (req.method() !== 'GET') { writes.push(req.method()); return route.abort() }
    if (url.hostname === 'cdn.tailwindcss.com') return route.continue()
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/user/profile/') return route.fulfill({ json: { id: 7 } })
    if (url.pathname !== '/api/site-feedback/') return route.fulfill({ json: {} })
    const results = filled ? [{
      receipt: '00000000-0000-4000-8000-000000000001', category: 'issue', module: 'general',
      status: 'open', description: 'test'.repeat(200), public_reply: '测试回复',
      revision: 1, created_at: '2026-01-01T00:00:00Z'
    }] : []
    return route.fulfill({ json: { version: 'site-feedback.e3.v1', owner_id: 7,
      staff: false, page: 1, pages: 1, count: results.length, results } })
  })
  await page.goto(origin + '/feedback')
  const button = name => page.getByRole('button', { name, exact: true })
  const area = page.getByLabel('问题描述')
  const geometry = () => page.evaluate(() =>
    ['.workspace-title', '.feedback-tabs', '.feedback-sheet:not([hidden] *)'].map(selector => {
      const { x, y } = document.querySelector(selector).getBoundingClientRect()
      return [x, y]
    }))
  await button('我的反馈').waitFor()
  await area.fill('布局测试草稿')
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    const before = await geometry()
    await button('我的反馈').click()
    await page.locator('.feedback-empty').waitFor()
    assert.deepEqual(await geometry(), before)
    const select = page.getByLabel('反馈处理状态')
    const refresh = button('刷新反馈列表')
    const a = await select.boundingBox(), b = await refresh.boundingBox()
    assert.equal(a.y, b.y)
    assert.equal(a.height, b.height)
    await select.selectOption('open')
    await page.getByText('没有符合当前状态的反馈。').waitFor()
    filled = true
    await refresh.click()
    await page.getByText('测试回复').waitFor()
    assert.deepEqual(await geometry(), before)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    filled = false
    await button('写反馈').click()
    assert.equal(await area.inputValue(), '布局测试草稿')
    assert.deepEqual(await geometry(), before)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await button('核对反馈内容').click()
  await button('返回修改反馈').click()
  assert.equal(await area.inputValue(), '布局测试草稿')
  await area.fill('')
  await page.goto(origin + '/discover')
  const toggle = page.locator('.discovery-filter-toggle')
  assert.equal(await toggle.evaluate(el => getComputedStyle(el).fontWeight), '800')
  // The catalog panel must not depend on the host providing window.open.
  await page.evaluate(() => { window.open = undefined })
  for (const width of [320, 700, 701, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await toggle.click()
    const panel = page.locator('#discovery-filters')
    assert.equal(await panel.evaluate(el => el.matches(':modal')), width <= 700)
    await panel.locator('#discovery-topic').click()
    await panel.getByPlaceholder('搜索题材').fill('测试')
    await page.keyboard.press('Escape')
    assert.ok(await panel.isVisible())
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    assert.ok(await toggle.evaluate(el => el === document.activeElement))
  }
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
  console.log('Feedback layout, draft, empty/results, preview and catalog keyboard navigation passed')
} finally {
  await browser.close()
}
