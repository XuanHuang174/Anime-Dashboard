// Real browser + isolated Django database. Never contact the deployed API.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = 'http://127.0.0.1:5194', backend = 'http://127.0.0.1:8073'
const fixture = JSON.parse(await readFile(new URL('../../.tools/homepage-a3-fixture.json', import.meta.url)))
const output = new URL('../../.tools/round2-a3-qa/', import.meta.url)
await mkdir(output, { recursive: true })
const report = { checks: [], errors: [], api: [] }
let failPreviewRecords = false
const check = (name, value = true) => { assert.ok(value, name); report.checks.push(name) }
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
async function contextFor(username, reducedMotion = 'reduce') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion })
  if (username) await context.addInitScript(({ tokens, origin }) => {
    if (location.origin !== origin) return
    localStorage.setItem('anime_journal_access_token', tokens.access)
    localStorage.setItem('anime_journal_refresh_token', tokens.refresh)
  }, { tokens: fixture.users[username], origin })
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) {
      if (failPreviewRecords && url.pathname === '/api/home/editorial/preview/records/') return route.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': origin }, body: JSON.stringify({ detail: '本机模拟预览读取失败' }) })
      const response = await route.fetch({ url: backend + url.pathname + url.search })
      report.api.push({ path: url.pathname, method: request.method(), status: response.status() })
      return route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': origin } })
    }
    if ([origin, backend].includes(url.origin)) return route.continue()
    // Font/tailwind runtime is the app's existing dependency; artwork falls back locally.
    if (['cdn.tailwindcss.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) return route.continue()
    return route.abort()
  })
  context.on('page', page => page.on('pageerror', error => report.errors.push(error.message)))
  return context
}
const ownerHeaders = { Authorization: `Bearer ${fixture.users.XHcode.access}` }
const publicContext = await contextFor()
const page = await publicContext.newPage()
page.setDefaultTimeout(20000)
const ownerContext = await contextFor('XHcode')
const editorPage = await ownerContext.newPage()
editorPage.setDefaultTimeout(20000)
async function readyHome(target) {
  await target.locator('.public-home-page[data-home-status="ready"]').waitFor()
  for (const id of ['home-records-title', 'home-featured-title']) await target.locator(`#${id}`).scrollIntoViewIfNeeded()
  await target.locator('[aria-labelledby="home-records-title"][data-home-status="ready"]').waitFor()
  await target.locator('[aria-labelledby="home-featured-title"][data-home-status="ready"]').waitFor()
}
async function openEditor(target) {
  await target.goto(origin + '/dashboard')
  await target.getByRole('button', { name: /编辑模式|预览模式/ }).waitFor()
  if (await target.getByRole('button', { name: /编辑模式/ }).count()) await target.getByRole('button', { name: /编辑模式/ }).click()
  await target.getByRole('button', { name: /数据管理/ }).waitFor()
  await target.getByRole('button', { name: /数据管理/ }).click()
  await target.getByRole('button', { name: /首页内容编排/ }).click()
  const dialog = target.getByRole('dialog', { name: '首页内容编排' })
  await dialog.getByLabel('展示方式').waitFor()
  return dialog
}
const candidate = (dialog, index) => dialog.locator('.home-editorial-candidates > div').filter({ hasText: fixture.records[index].title })
try {
  await page.goto(origin)
  await readyHome(page)
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    check(`home-no-overflow-${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    check(`owner-avatar-vertically-centered-${width}`, await page.locator('.public-home-feature-ring').evaluate(node => {
      const a = node.getBoundingClientRect(), b = node.closest('.public-home-feature').getBoundingClientRect()
      return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) <= 1
    }))
    check(`poster-fills-frame-${width}`, await page.locator('.public-home-preview-poster img').evaluateAll(images => images.every(image => {
      const a = image.getBoundingClientRect(), b = image.parentElement.getBoundingClientRect(), style = getComputedStyle(image)
      return style.objectFit === 'cover' && a.width >= b.width - 8 && a.height >= b.height - 8
    })))
  }
  check('requested-heading', await page.getByRole('heading', { name: '从站长的手账里挑几页', exact: true }).count() === 1)
  await page.setViewportSize({ width: 1440, height: 900 })
  const link = page.locator('.public-home-column-preview').first()
  await link.scrollIntoViewIfNeeded()
  const targetHref = await link.getAttribute('href')
  const entry = new URL(targetHref, origin).searchParams.get('entry')
  const previousTop = await page.locator('#home-featured-title').evaluate(node => node.getBoundingClientRect().top)
  await link.click()
  const card = page.locator(`[data-entry-id="${entry}"].is-home-target`)
  await card.waitFor()
  check('featured-locates-and-focuses-without-modal', await card.evaluate(node => document.activeElement === node) && await page.getByRole('dialog').count() === 0)
  await card.click()
  await page.getByRole('button', { name: /关闭详情/ }).waitFor()
  check('explicit-card-click-still-opens-detail')
  await page.getByRole('button', { name: /关闭详情/ }).click()
  await page.goBack()
  await page.locator('[aria-labelledby="home-records-title"][data-home-status="ready"]').waitFor()
  await page.locator('[aria-labelledby="home-featured-title"][data-home-status="ready"]').waitFor()
  await page.waitForFunction(expected => Math.abs(document.getElementById('home-featured-title').getBoundingClientRect().top - expected) < 8, previousTop)
  check('browser-back-restores-public-reading-position')
  await page.screenshot({ path: fileURLToPath(new URL('home-before.png', output)), fullPage: true })

  let dialog = await openEditor(editorPage)
  check('site-owner-has-editor-entry')
  await dialog.getByLabel('展示方式').selectOption('manual')
  await dialog.getByLabel('主题标题', { exact: true }).fill('A3 手动主题验收')
  await dialog.getByLabel('导语／推荐理由').fill('这是一份独立于原始感想的首页导语。')
  for (const index of [0, 1, 2]) await candidate(dialog, index).getByRole('button', { name: '选择', exact: true }).click()
  await dialog.getByLabel('海报取景').first().selectOption('top')
  await dialog.getByRole('button', { name: '上移第 2 部', exact: true }).click()
  await dialog.getByRole('navigation').getByRole('button', { name: '从站长的手账里挑几页' }).click()
  await dialog.getByLabel('展示方式').selectOption('manual')
  check('duplicate-across-sections-disabled', await candidate(dialog, 0).getByRole('button', { name: '另一处已使用' }).isDisabled())
  for (const index of [3, 4, 5]) await candidate(dialog, index).getByRole('button', { name: '选择', exact: true }).click()
  await dialog.getByLabel('首页短推荐').first().fill('首页专用短推荐，不改变手账原文。')
  await dialog.getByLabel('海报取景').first().selectOption('bottom')
  await dialog.getByRole('button', { name: '保存草稿', exact: true }).click()
  await dialog.getByText('草稿已保存，公开首页尚未改变。').waitFor()
  let response = await publicContext.request.get(backend + '/api/home/selection/')
  check('saved-draft-does-not-change-public-home', (await response.json()).selection.title !== 'A3 手动主题验收')
  check('publish-disabled-before-preview', await dialog.getByRole('button', { name: '发布首页', exact: true }).isDisabled())
  failPreviewRecords = true
  await dialog.getByRole('button', { name: '预览首页', exact: true }).click()
  const frame = editorPage.frameLocator('iframe[title="首页草稿预览"]')
  await frame.getByRole('heading', { name: 'A3 手动主题验收', exact: true }).waitFor()
  await dialog.getByText('草稿预览尚有内容未能读取，请重新预览后再发布。').waitFor()
  check('failed-preview-cannot-enable-publish', await dialog.getByRole('button', { name: '发布首页', exact: true }).isDisabled())
  failPreviewRecords = false
  await frame.locator('[aria-labelledby="home-records-title"]').getByRole('button', { name: '重新读取' }).click()
  await editorPage.waitForFunction(() => !document.querySelector('.home-editorial-publish').disabled)
  check('saved-revision-preview-loads-real-home-and-enables-publish')
  check('manual-crop-position-reaches-preview', await frame.locator('.public-home-pick-books img').nth(1).evaluate(node => node.style.objectPosition.includes('top')))
  await dialog.getByLabel('预览尺寸').selectOption('phone')
  check('phone-preview-is-390px', await dialog.locator('iframe').evaluate(node => node.getBoundingClientRect().width === 390))
  await editorPage.screenshot({ path: fileURLToPath(new URL('editor-phone-preview.png', output)) })
  await dialog.getByRole('button', { name: '发布首页', exact: true }).click()
  await dialog.getByText('首页内容已发布。').waitFor()
  response = await publicContext.request.get(backend + '/api/home/selection/')
  const selection = (await response.json()).selection
  check('published-order-and-title', selection.title === 'A3 手动主题验收' && selection.records.map(row => row.id).join(',') === [1, 0, 2].map(index => fixture.records[index].id).join(','))
  response = await publicContext.request.get(backend + '/api/home/records/')
  const publishedRecords = (await response.json()).results
  check('published-records-exact-order', publishedRecords.map(row => row.id).join(',') === [3, 4, 5].map(index => fixture.records[index].id).join(','))
  check('homepage-note-is-published-separately', publishedRecords[0].excerpt === '首页专用短推荐，不改变手账原文。')

  // Dirty edits survive explicit close/Escape and backdrop; conflict does not discard them.
  await dialog.getByLabel('主题标题', { exact: true }).fill('尚未保存的本页编辑')
  await editorPage.keyboard.press('Escape')
  await dialog.getByText('本页尚有未保存编辑，是否放弃这些编辑？已保存的草稿仍会保留。').waitFor()
  await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
  await editorPage.mouse.click(10, 450)
  check('backdrop-keeps-editor-open', await dialog.isVisible())
  const current = await (await ownerContext.request.get(backend + '/api/home/editorial/', { headers: ownerHeaders })).json()
  current.draft.selection.title = '另一标签页保存的草稿'
  response = await ownerContext.request.patch(backend + '/api/home/editorial/', { headers: ownerHeaders, data: { revision: current.revision, draft: current.draft } })
  assert.equal(response.status(), 200)
  await dialog.getByRole('button', { name: '保存草稿', exact: true }).click()
  await dialog.getByRole('alert').filter({ hasText: /更新|变化|版本/ }).waitFor()
  check('stale-save-retains-local-edit', await dialog.getByLabel('主题标题', { exact: true }).inputValue() === '尚未保存的本页编辑')
  check('stale-save-blocks-further-write', await dialog.getByRole('button', { name: '保存草稿', exact: true }).isDisabled())
  await dialog.getByRole('button', { name: '重新读取', exact: true }).click()
  await dialog.getByRole('button', { name: '放弃本页编辑', exact: true }).click()
  await editorPage.waitForFunction(() => document.querySelector('.home-editorial-selection-fields input')?.value === '另一标签页保存的草稿')
  check('conflict-reload-fetches-newest-draft')
  for (const width of [390, 320]) {
    await editorPage.setViewportSize({ width, height: 900 })
    check(`editor-no-overflow-${width}`, await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.querySelector('.curation-dialog-body').scrollWidth <= node.querySelector('.curation-dialog-body').clientWidth + 1))
    check(`cancel-is-rightmost-footer-action-${width}`, await dialog.locator('footer button').last().textContent() === '取消')
  }
  await editorPage.screenshot({ path: fileURLToPath(new URL('editor-320.png', output)) })
  await dialog.getByRole('button', { name: '取消', exact: true }).click()

  await editorPage.setViewportSize({ width: 1440, height: 900 })
  await editorPage.goto(origin)
  await readyHome(editorPage)
  const homeOffset = await editorPage.locator('#home-featured-title').evaluate(node => node.getBoundingClientRect().top)
  await editorPage.locator('.public-site-nav nav a[href="/dashboard"]').evaluate(node => node.click())
  await editorPage.getByRole('button', { name: /返回首页/ }).click()
  await editorPage.waitForFunction(expected => document.querySelector('[aria-labelledby="home-featured-title"][data-home-status="ready"]') && Math.abs(document.getElementById('home-featured-title').getBoundingClientRect().top - expected) < 8, homeOffset)
  check('private-journal-return-restores-public-reading-position')

  const readerContext = await contextFor('A3PrivateReader')
  const reader = await readerContext.newPage()
  await reader.goto(origin + '/dashboard')
  await reader.getByRole('button', { name: /编辑模式|预览模式/ }).waitFor()
  if (await reader.getByRole('button', { name: /编辑模式/ }).count()) await reader.getByRole('button', { name: /编辑模式/ }).click()
  await reader.getByRole('button', { name: /数据管理/ }).waitFor()
  await reader.getByRole('button', { name: /数据管理/ }).click()
  check('ordinary-user-has-no-editor-entry', await reader.getByRole('button', { name: /首页内容编排/ }).count() === 0)
  response = await readerContext.request.get(backend + '/api/home/editorial/', { headers: { Authorization: `Bearer ${fixture.users.A3PrivateReader.access}` } })
  check('server-rejects-ordinary-user', response.status() === 403)
  response = await publicContext.request.get(backend + '/api/home/editorial/')
  check('server-rejects-anonymous-editor', response.status() === 401)
  await readerContext.close()

  await page.goto(origin)
  await readyHome(page)
  await page.screenshot({ path: fileURLToPath(new URL('home-published.png', output)), fullPage: true })
  await page.getByRole('link', { name: /沿着这个主题翻一翻/ }).click()
  await page.locator('.memphis-anime-list').waitFor()
  check('manual-theme-preserves-record-id-scope', new URL(page.url()).searchParams.get('record_ids') === selection.records.map(row => row.id).join(','))
  await page.goto(origin + '/featured?entry=2147483640')
  await page.getByText('这份推荐可能已经撤下，你仍可浏览其他精选内容。', { exact: true }).waitFor()
  check('withdrawn-featured-link-keeps-list-usable', await page.locator('.featured-column-card').count() === 2 && await page.locator('#detailModal').count() === 0)
  const motionContext = await contextFor(null, 'no-preference')
  const motionPage = await motionContext.newPage()
  await motionPage.goto(origin + targetHref)
  await motionPage.locator(`[data-entry-id="${entry}"].is-home-target`).waitFor()
  await motionPage.waitForFunction(id => {
    const top = document.querySelector(`[data-entry-id="${id}"]`).getBoundingClientRect().top
    return top >= 0 && top < innerHeight && (Math.abs(top - 24) < 8 || Math.abs(scrollY + innerHeight - document.scrollingElement.scrollHeight) < 2)
  }, entry)
  check('animated-featured-locates-after-card-entrance', await motionPage.locator('#detailModal').count() === 0)
  await motionContext.close()
  check('no-browser-runtime-errors', report.errors.length === 0)
  console.log(JSON.stringify({ passed: report.checks.length, checks: report.checks, errors: report.errors }, null, 2))
} catch (error) {
  await editorPage.screenshot({ path: fileURLToPath(new URL('failure.png', output)) })
  await writeFile(new URL('failure-body.txt', output), await editorPage.locator('body').innerText())
  throw error
} finally {
  await writeFile(new URL('report.json', output), JSON.stringify(report, null, 2))
  await browser.close()
}
