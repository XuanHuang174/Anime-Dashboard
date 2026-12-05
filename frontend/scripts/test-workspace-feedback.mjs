// Read-only local UX checks. API writes are always blocked.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:process.env.WORKSPACE_MOTION||'no-preference'})
const checks=[],errors=[],writes=[];let hold=false,gates=[]
await context.route('**/*',async route=>{
 const r=route.request(),u=new URL(r.url())
 if(u.pathname.startsWith('/api/')){
  if(!['GET','HEAD','OPTIONS'].includes(r.method())){writes.push(u.pathname);return route.abort()}
  if(hold&&/^\/api\/(rankings\/(overview\/)?|season\/|discovery\/)/.test(u.pathname))await new Promise(resolve=>gates.push(resolve))
  try{return await route.fulfill({response:await route.fetch({url:'http://127.0.0.1:8073'+u.pathname+u.search})})}catch{return route.abort().catch(()=>{})}
 }
 if(u.hostname==='media.example.test')return route.fulfill({status:404,contentType:'text/plain',body:'synthetic missing'})
 return route.continue()
})
const page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message))
const release=()=>{hold=false;const waiting=gates;gates=[];waiting.forEach(f=>f())}
try{
 for(const path of ['/discover','/season?year=2025&quarter=4','/rankings','/rankings?view=data']){
  hold=true;await page.goto('http://127.0.0.1:5194'+path);await page.locator('main .workspace-loading').waitFor()
  assert.equal(await page.locator('main [role=status]').count(),1,'single loading announcement')
  for(const width of [1440,320]){
   await page.setViewportSize({width,height:900});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'loading overflow '+path)
  }
  if(path==='/rankings?view=data'){
   await page.waitForTimeout(8200);await page.getByRole('button',{name:'重新读取',exact:true}).waitFor();await page.getByRole('button',{name:'重新读取',exact:true}).click()
  }
  if(process.env.WORKSPACE_MOTION==='reduce')assert.equal(await page.locator('.workspace-skeleton>i').first().evaluate(n=>getComputedStyle(n).animationName),'none')
  release();await page.locator('main .workspace-loading').waitFor({state:'hidden'});checks.push('skeleton-single-status-retry-'+path)
 }
 await page.setViewportSize({width:1440,height:900});await page.keyboard.press('Tab');await page.getByRole('button',{name:'人数',exact:true}).focus()
 assert(await page.getByRole('button',{name:'人数',exact:true}).evaluate(n=>getComputedStyle(n).outlineStyle==='solid'),'visible keyboard focus')
 await page.keyboard.press('Enter');assert.equal(await page.getByRole('button',{name:'人数',exact:true}).getAttribute('aria-pressed'),'true');checks.push('keyboard-chart-focus')
 await page.evaluate(()=>scrollTo({top:250,behavior:'instant'}));const box=await page.locator('.public-site-nav').boundingBox();assert(Math.abs(box.y)<1);checks.push('fixed-header-stable')
 await page.goto('http://127.0.0.1:5194/');const link=page.locator('.public-home-explore').first();await link.waitFor();await link.scrollIntoViewIfNeeded();const before=await link.evaluate(n=>getComputedStyle(n).boxShadow);await link.hover();await page.waitForTimeout(250);assert.notEqual(await link.evaluate(n=>getComputedStyle(n).boxShadow),before);checks.push('homepage-card-hover')
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
 await mkdir(new URL('../../.tools/public-workspace-qa/',import.meta.url),{recursive:true});await writeFile(new URL(`../../.tools/public-workspace-qa/feedback-${process.env.WORKSPACE_MOTION||'normal'}.json`,import.meta.url),JSON.stringify({checks,errors,writes},null,2));console.log(JSON.stringify({checks:checks.length,errors,writes}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),body:(await page.locator('body').innerText()).slice(0,1400)}));throw error}
finally{release();await browser.close()}
