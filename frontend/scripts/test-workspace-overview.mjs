import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin=process.env.WORKSPACE_ORIGIN||'http://127.0.0.1:5194',live=!!process.env.WORKSPACE_ORIGIN
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:process.env.WORKSPACE_MOTION||'no-preference'})
const checks=[],errors=[],reads=[],writes=[]
let fail=false,slow=false
await context.route('**/*',async route=>{
 const r=route.request(),u=new URL(r.url())
 if(u.pathname.startsWith('/api/')){
  if(!['GET','HEAD','OPTIONS'].includes(r.method())){writes.push(u.pathname);return route.abort()}
  reads.push(u.pathname)
  if(u.pathname==='/api/rankings/overview/'&&fail)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({detail:'synthetic source changed'})})
  if(u.pathname==='/api/rankings/overview/'&&slow)await new Promise(resolve=>setTimeout(resolve,1200))
  if(!live)return route.fulfill({response:await route.fetch({url:'http://127.0.0.1:8073'+u.pathname+u.search})})
 }
 if(!live&&u.hostname==='media.example.test')return route.fulfill({status:404,contentType:'text/plain',body:'synthetic missing poster'})
 return route.continue()
})
const page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.message))
const ready=()=>page.waitForFunction(()=>{const n=document.querySelector('.rankings-page');return n?.dataset.ready==='true'&&n.dataset.query===location.search})
try{
 await page.goto(origin+'/rankings?view=data');await ready()
 assert.equal(reads.filter(p=>p==='/api/rankings/overview/').length,1)
 assert(!reads.includes('/api/rankings/stats/')&&!reads.includes('/api/rankings/explore/'))
 await page.locator('.ranking-mini-row').first().waitFor()
 assert(await page.locator('.ranking-mini-row').first().evaluate(e=>e.getBoundingClientRect().top<innerHeight),'representative visible in first fold')
 checks.push('single-version-overview-first-fold')
 const sample=await page.locator('.ranking-sample h3').innerText()
 for(const width of [1440,768,390,320]){
  await page.setViewportSize({width,height:900})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overview overflow '+width)
  for(const name of ['题材','年份','人数','评分']){await page.locator('.workspace-chart-tabs').getByRole('button',{name,exact:true}).click();assert.equal(await page.locator('.ranking-sample h3').innerText(),sample)}
  checks.push('overview-tabs-'+width)
 }
 await page.setViewportSize({width:1440,height:900})
 await page.getByRole('button',{name:'年份',exact:true}).click()
 const detail=page.locator('.ranking-mini-row a').first();await detail.scrollIntoViewIfNeeded();const y=await page.evaluate(()=>scrollY)
 await detail.click();await page.locator('.discovery-detail-hero').waitFor();await page.getByRole('link',{name:'阅读简介 ↓',exact:true}).click()
 await page.getByRole('link',{name:'← 返回榜单与数据',exact:true}).click();await ready();await page.waitForTimeout(150)
 assert.equal(await page.getByRole('button',{name:'年份',exact:true}).getAttribute('aria-pressed'),'true')
 assert(Math.abs(await page.evaluate(()=>scrollY)-y)<10);checks.push('overview-chart-detail-return')
 const year=await page.getByLabel('分布年份',{exact:true}).locator('option').nth(1).getAttribute('value')
 await page.getByLabel('分布年份',{exact:true}).selectOption(year);await ready()
 assert.equal(new URL(page.url()).searchParams.get('data_mode'),'works');assert.equal(new URL(page.url()).searchParams.get('year'),year)
 assert(await page.locator('.ranking-row').count()>0);checks.push('chart-drill-works')
 await page.getByLabel('数据作品排序').selectOption('oldest');await ready();assert.equal(new URL(page.url()).searchParams.get('sort'),'oldest');checks.push('explicit-chronological-sort')
 await page.goto(origin+'/rankings?view=data&data_mode=works');await ready()
 if(!live){await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();assert.equal(new URL(page.url()).searchParams.get('page'),'2');assert(new URL(page.url()).searchParams.get('context'));checks.push('complete-sample-signed-pagination')}
 fail=true;await page.goto(origin+'/rankings?view=data');await page.getByRole('alert').waitFor();assert.equal(await page.locator('.ranking-mini-row').count(),0);assert.equal(await page.locator('.workspace-chart').count(),0)
 fail=false;await page.getByRole('button',{name:'重新读取当前条件',exact:true}).click();await ready();checks.push('source-conflict-clear-and-retry')
 await mkdir(new URL('../../.tools/public-workspace-qa/',import.meta.url),{recursive:true})
 await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}))
 await page.screenshot({path:fileURLToPath(new URL(`../../.tools/public-workspace-qa/overview-${live?'live':'local'}.png`,import.meta.url)),fullPage:true})
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
 await writeFile(new URL(`../../.tools/public-workspace-qa/overview-${live?'live':'local'}.json`,import.meta.url),JSON.stringify({checks,errors,writes},null,2));console.log(JSON.stringify({checks:checks.length,errors,writes}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),body:(await page.locator('body').innerText()).slice(0,1600)}));throw error}
finally{await browser.close()}
