// B3 production build + isolated local API; no real users or upstream writes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin='http://127.0.0.1:5194', backend='http://127.0.0.1:8073'
const output=new URL('../../.tools/round2-b3-qa/',import.meta.url)
await mkdir(output,{recursive:true})
const sessions=JSON.parse(await readFile(new URL('../../.tools/round2-b2-qa/sessions.local.json',import.meta.url),'utf8'))
const artwork=await readFile(new URL('../public/artwork/koisinu-6cf3513aac2f56b6-480.webp',import.meta.url))
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:process.env.B3_MOTION || 'no-preference'})
const page=await context.newPage(), checks=[],errors=[]
page.on('pageerror',e=>errors.push(e.message))
let delayed=false
await context.route('**/*',async route=>{
 const url=new URL(route.request().url())
 if(url.pathname.startsWith('/api/')) {
  if(delayed && url.pathname==='/api/discovery/') await new Promise(r=>setTimeout(r,700))
  return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
 }
 if(['media.example.test','covers.example.test'].includes(url.hostname))return route.fulfill({status:200,contentType:'image/webp',body:artwork})
 if(url.hostname==='127.0.0.1')return route.continue()
 return route.abort()
})
const check=(label,value)=>{assert.ok(value,label);checks.push(label)}
const ready=()=>page.waitForFunction(()=>document.querySelector('.discovery-grid') && !document.querySelector('.discovery-skeletons'))
const positioned=()=>page.waitForFunction(()=>{
 const target=document.querySelector('.discovery-result-bar').getBoundingClientRect(),nav=document.querySelector('.public-site-nav').getBoundingClientRect()
 return Math.abs(target.top-nav.height-16)<4
})
try {
 await page.goto(origin+'/discover');await ready()
 for(const width of [1440,768,390,320]) {
  await page.setViewportSize({width,height:1000})
  check('directory-no-overflow-'+width,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(100)
  await page.screenshot({path:fileURLToPath(new URL('opening-'+width+'.png',output))})
  await page.evaluate(()=>scrollTo(0,700))
  await page.waitForTimeout(60)
  check('compact-sticky-navbar-'+width,await page.locator('.public-site-nav').evaluate(n=>n.getBoundingClientRect().top===0&&n.getBoundingClientRect().height<=76))
  await page.screenshot({path:fileURLToPath(new URL('directory-'+width+'.png',output))})
 }
 await page.setViewportSize({width:1440,height:1000})
 await page.getByRole('button',{name:'日常',exact:true}).click();await ready();await positioned()
 check('genre-filter-reveals-first-row',true)
 await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();await positioned()
 check('pagination-reveals-first-row',true)
 const search=page.getByRole('searchbox',{name:'查找动画'})
 await search.click();await page.waitForTimeout(80)
 await search.fill('1900000000');const y=await page.evaluate(()=>scrollY)
 await page.waitForURL(/q=1900000000/);await ready()
 check('debounced-input-keeps-focus-and-position',await search.evaluate(n=>n===document.activeElement)&&Math.abs((await page.evaluate(()=>scrollY))-y)<5)
 await search.press('Enter');await positioned()
 check('explicit-submit-focuses-results',await page.locator('.discovery-result-bar').evaluate(n=>n===document.activeElement))
 await search.click();await search.fill('不存在的本机合成番剧');await search.press('Enter')
 await page.getByRole('heading',{name:'这一页还没有匹配的故事。',exact:true}).waitFor();await positioned()
 check('empty-results-use-the-same-accessible-target',await page.locator('.discovery-result-bar').evaluate(n=>n===document.activeElement))
 await page.goto(origin+'/discover');await ready()
 delayed=true
 await page.getByRole('button',{name:'日常',exact:true}).click()
 await page.mouse.wheel(0,200);await page.waitForTimeout(100);const manuallyScrolled=await page.evaluate(()=>scrollY)
 await ready();await page.waitForTimeout(120)
 check('manual-scroll-cancels-delayed-jump',Math.abs((await page.evaluate(()=>scrollY))-manuallyScrolled)<5)
 delayed=false
 await page.goto(origin+'/discover');await ready()
 await page.locator('.discovery-card').nth(12).scrollIntoViewIfNeeded()
 const oldY=await page.evaluate(()=>scrollY)
 await page.locator('.discovery-card').nth(12).locator('.discovery-cover-link').click()
 await page.locator('.discovery-detail-hero').waitFor()
 await page.getByRole('link',{name:'← 返回动画目录',exact:true}).click();await ready()
 await page.waitForFunction(y=>Math.abs(scrollY-y)<8,oldY)
 check('detail-return-restores-reading',true)
 await page.evaluate(user=>{localStorage.setItem('anime_journal_access_token',user.access);localStorage.setItem('anime_journal_refresh_token',user.refresh)},sessions.users[0])
 await page.goto(origin+'/discover/1900000002');await page.locator('.discovery-detail-hero').waitFor()
 for(const width of [1440,768,390,320]) {
  await page.setViewportSize({width,height:1000})
  check('detail-no-overflow-'+width,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(100)
  await page.screenshot({path:fileURLToPath(new URL('detail-'+width+'.png',output))})
  await page.getByRole('button',{name:/安排B2.*观看计划/}).click()
  const plan=page.getByRole('dialog',{name:'加入观看计划',exact:true})
  await plan.waitFor()
  await plan.evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished.catch(()=>{}))))
  check('plan-label-and-button-layout-'+width,await plan.evaluate(n=>{
   const primary=n.querySelector('footer .plan-primary'),cancel=n.querySelector('footer button:last-child')
   return n.querySelector('.plan-sticker').textContent==='WATCH PLAN'&&getComputedStyle(primary).backgroundColor==='rgb(78, 205, 196)'&&Number(getComputedStyle(primary).fontWeight)>=800&&primary.getBoundingClientRect().left<cancel.getBoundingClientRect().left
  }))
  check('dialog-no-overflow-'+width,await plan.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  await page.screenshot({path:fileURLToPath(new URL('plan-'+width+'.png',output))})
  await plan.getByRole('button',{name:'取消',exact:true}).click()
 }
 await page.getByRole('button',{name:/将B2.*收录到私人片单/}).click()
 const collect=page.getByRole('dialog',{name:'从作品收录到片单',exact:true});await collect.waitFor()
 check('collection-heading-gap-and-bold-actions',await collect.evaluate(n=>{
  const heading=n.querySelector('h2'),sticker=n.querySelector('.plan-sticker'),button=n.querySelector('footer .plan-primary')
  return heading.getBoundingClientRect().top-sticker.getBoundingClientRect().bottom>=11&&Number(getComputedStyle(button).fontWeight)>=800
 }))
 await collect.getByRole('button',{name:'取消',exact:true}).click()
 check('no-runtime-errors',errors.length===0)
 await writeFile(new URL('report.json',output),JSON.stringify({checks,errors},null,2))
 console.log(JSON.stringify({checks:checks.length,errors}))
}finally{await browser.close()}
