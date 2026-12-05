import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin=process.env.WORKSPACE_ORIGIN||'http://127.0.0.1:5194',live=!!process.env.WORKSPACE_ORIGIN
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:process.env.WORKSPACE_MOTION||'no-preference'})
const checks=[],errors=[],writes=[]
await context.route('**/*',async route=>{
 const r=route.request(),url=new URL(r.url())
 if(!['GET','HEAD','OPTIONS'].includes(r.method())){if(url.pathname.startsWith('/api/'))writes.push(url.pathname);return route.abort()}
 if(!live&&url.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:'http://127.0.0.1:8073'+url.pathname+url.search})})
 if(!live&&url.hostname==='media.example.test')return route.fulfill({status:404,contentType:'text/plain',body:'synthetic missing poster'})
 return route.continue()
})
const page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.message))
try{
 for(const [path,card,label] of [['/discover?scope=all&sort=score','.discovery-card','动画目录'],[live?'/season':'/season?year=2025&quarter=4','.season-card','本季与放送'],['/rankings','.ranking-row','榜单与数据']]){
  await page.goto(origin+path);await page.locator(card).first().waitFor()
  for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:1000})
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+label+' '+width)
   assert(await page.evaluate(()=>{const main=document.querySelector('main'),nav=document.querySelector('.public-site-nav__inner');return Math.abs(main.getBoundingClientRect().left+parseFloat(getComputedStyle(main).paddingLeft)-nav.getBoundingClientRect().left-parseFloat(getComputedStyle(nav).paddingLeft))<1}),'aligned '+label+' '+width)
   checks.push(`aligned-${label}-${width}`)
  }
  await page.setViewportSize({width:1440,height:1000})
  const work=page.locator(card).first();await work.locator('a').first().scrollIntoViewIfNeeded();const y=await page.evaluate(()=>scrollY),url=page.url()
  await work.locator('a').first().click();await page.locator('.discovery-detail-hero').waitFor();const index=await page.evaluate(()=>history.state?.idx),detail=page.url()
  await page.getByRole('link',{name:'阅读简介 ↓',exact:true}).click();await page.locator('#discovery-story-title').waitFor()
  assert.equal(page.url(),detail);assert.equal(await page.evaluate(()=>history.state?.idx),index)
  assert(await page.getByRole('link',{name:`← 返回${label}`,exact:true}).count())
  await page.getByRole('link',{name:`← 返回${label}`,exact:true}).click();await page.locator(card).first().waitFor();await page.waitForTimeout(200)
  assert.equal(page.url(),url);assert(Math.abs(await page.evaluate(()=>scrollY)-y)<10)
  checks.push(`story-return-${label}`)
 }
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
 await mkdir(new URL('../../.tools/public-workspace-qa/',import.meta.url),{recursive:true})
 await writeFile(new URL(`../../.tools/public-workspace-qa/${live?'live':'local'}.json`,import.meta.url),JSON.stringify({checks,errors,writes},null,2))
 console.log(JSON.stringify({checks:checks.length,errors,writes}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),text:(await page.locator('body').innerText()).slice(0,1800)}));throw error}
finally{await browser.close()}
