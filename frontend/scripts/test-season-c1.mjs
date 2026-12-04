import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin='http://127.0.0.1:5194',backend='http://127.0.0.1:8073'
const fixture=JSON.parse(await readFile(new URL('../../.tools/homepage-a3-fixture.json',import.meta.url)))
const browser=await chromium.launch({headless:true,channel:'msedge'}),checks=[],errors=[]
let activePage
await mkdir(new URL('../../.tools/season-c1-qa/',import.meta.url),{recursive:true})
try{
 for(const member of [false,true]){
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'no-preference'})
  if(member)await context.addInitScript(tokens=>{localStorage.setItem('anime_journal_access_token',tokens.access);localStorage.setItem('anime_journal_refresh_token',tokens.refresh)},fixture.users.A3PrivateReader)
  await context.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url())
   if(url.pathname.startsWith('/api/')){
    assert(['GET','HEAD','OPTIONS'].includes(r.method()),'C1 browser must be read-only')
    return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
   }
   if(['127.0.0.1','cdn.tailwindcss.com','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(url.hostname))return route.continue()
   return route.abort()
  })
  const page=await context.newPage();activePage=page;page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message))
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000})
   await page.goto(origin+'/showcase?page_size=24')
   await page.getByText('A3 公开作品 0',{exact:true}).first().waitFor();await page.waitForTimeout(900)
   const nav=page.locator('.public-site-nav'),geometry=await nav.boundingBox()
   await page.getByText('A3 公开作品 0',{exact:true}).first().click()
   const modal=page.locator('#detailModal');await modal.waitFor();await page.waitForTimeout(850)
   assert(await nav.evaluate(n=>n.inert&&getComputedStyle(n).opacity==='0'),'nav concealed and inert')
   const rect=await nav.boundingBox();assert.equal(rect.height,geometry.height);assert.equal(rect.y,0)
   assert(await modal.locator('#modalTitle').evaluate(n=>n.getBoundingClientRect().top>=0),'detail title visible')
   await modal.getByRole('button',{name:'关闭',exact:true}).last().click()
   await modal.waitFor({state:'hidden'});await page.waitForTimeout(250)
   assert(await nav.evaluate(n=>!n.inert&&getComputedStyle(n).opacity==='1'),'nav restored')
   assert.equal((await nav.boundingBox()).height,geometry.height)
   checks.push(`detail-nav-only-motion-${member}-${width}`)
  }
  await page.setViewportSize({width:1440,height:1000})
  await page.goto(origin+'/showcase?page_size=24');await page.getByText('A3 公开作品 0',{exact:true}).first().waitFor()
  const toFeatured=page.locator('.public-site-footer a[href="/featured"]')
  await toFeatured.scrollIntoViewIfNeeded();await page.waitForTimeout(100);const previousY=await page.evaluate(()=>scrollY)
  await toFeatured.click();await page.waitForURL('**/featured');await page.getByRole('button',{name:'返回上一页',exact:true}).click()
  await page.waitForURL('**/showcase?page_size=24');await page.getByText('A3 公开作品 0',{exact:true}).first().waitFor();await page.waitForTimeout(500)
  assert(Math.abs((await page.evaluate(()=>scrollY))-previousY)<5,'return reading position')
  checks.push(`featured-return-origin-position-${member}`)
  await page.locator('.public-site-nav a[href="/universe"]').click();await page.waitForURL('**/universe')
  await page.getByRole('button',{name:'返回上一页',exact:true}).click();await page.waitForURL('**/showcase?page_size=24')
  checks.push(`universe-return-origin-${member}`)
  // New document has no trusted in-app history, even if the browser had a site before it.
  await page.goto(origin+'/featured');await page.getByRole('button',{name:'返回上一页',exact:true}).click();await page.waitForURL(origin+'/')
  checks.push(`direct-entry-home-fallback-${member}`)
  await page.goto(origin+'/featured');await page.locator('.featured-column-card').first().click()
  await page.locator('#detailModal').waitFor();await page.keyboard.press('Escape')
  await page.locator('#detailModal').waitFor({state:'hidden'});await page.waitForTimeout(220)
  assert(await page.locator('.public-site-nav').evaluate(n=>!n.inert&&getComputedStyle(n).opacity==='1'))
  checks.push(`featured-early-escape-restores-navigation-${member}`)
  await page.goto(origin+'/shared/XHcode');await page.getByText('A3 公开作品 0',{exact:true}).first().click()
  await page.locator('#detailModal').waitFor();await page.waitForTimeout(200)
  assert(await page.locator('.public-site-nav').evaluate(n=>n.inert&&getComputedStyle(n).opacity==='0'))
  await page.keyboard.press('Escape');await page.locator('#detailModal').waitFor({state:'hidden'})
  checks.push(`shared-journal-detail-navigation-${member}`)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.getByText('A3 公开作品 0',{exact:true}).first().click();await page.locator('#detailModal').waitFor()
  assert(await page.locator('.public-site-nav').evaluate(n=>getComputedStyle(n).transitionDuration==='0s'))
  await page.keyboard.press('Escape');await page.locator('#detailModal').waitFor({state:'hidden'})
  checks.push(`reduced-motion-navigation-${member}`)
  await context.close()
 }
 assert.deepEqual(errors,[])
 await writeFile(new URL('../../.tools/season-c1-qa/report.json',import.meta.url),JSON.stringify({checks,errors},null,2))
 console.log(JSON.stringify({checks:checks.length,errors}))
}catch(error){
 console.log(JSON.stringify({errors,checks,url:activePage?.url(),buttons:await activePage?.locator('button').allTextContents(),text:(await activePage?.locator('body').innerText()).slice(0,3500)}))
 await activePage?.screenshot({path:'../.tools/season-c1-qa/failure.png'})
 throw error
}finally{await browser.close()}
