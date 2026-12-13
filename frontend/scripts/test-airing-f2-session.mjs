// Separate read-only race check; can run against an already-used synthetic fixture.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
const{chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const f=JSON.parse(await readFile('../.tools/airing-f2-fixture.json','utf8')),base='http://127.0.0.1:5197',backend='http://127.0.0.1:8076'
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const context=await browser.newContext({viewport:{width:390,height:1000}})
  await context.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},f.users.owner)
  await context.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===base&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+u.pathname+u.search})});if(u.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art});return route.continue()})
  const page=await context.newPage();page.setDefaultTimeout(20000)
  await page.goto(`${base}/dashboard?calendar=1&date=${f.date}&span=day&layers=broadcast`)
  const cal=page.locator('.airing-workspace');await cal.locator('[data-work-id="1902800001"]').waitFor()
  let release,seen,held=true
  const gate=new Promise(r=>release=r),observed=new Promise(r=>seen=r)
  await page.route('**/api/airing/mine/?*',async route=>{if(!held)return route.fallback();held=false;const u=new URL(route.request().url()),response=await route.fetch({url:backend+u.pathname+u.search});seen();await gate;try{await route.fulfill({response})}catch{/* original owner request was aborted during the switch */}})
  await cal.getByRole('button',{name:'刷新日程',exact:true}).click();await observed
  await page.evaluate(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh);window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},f.users.other)
  await cal.locator('[data-work-id="1902800003"]').waitFor();release()
  await page.waitForTimeout(150)
  assert.equal(await cal.locator('[data-work-id="1902800001"]').count(),0)
  assert.equal(await cal.locator('[data-work-id="1902800002"]').count(),0)
  assert.equal(await cal.locator('.airing-row').count(),1)
  await page.goto(`${base}/discover/1902800001`);await page.locator('#show-airing').click();await page.locator('.work-airing-next').waitFor();assert.ok(await page.locator('.work-airing ol>li').count()<=4)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  console.log('F2 read-only session check passed: late owner response discarded after account switch; compact detail renders at 390px.')
}finally{await browser.close()}
