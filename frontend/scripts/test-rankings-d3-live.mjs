// Anonymous production checks only; all browser application writes are blocked.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin='https://xh-anime.com',backend='https://anime-dashboard-api-dv0s.onrender.com'
const out=new URL('../../.tools/rankings-d3-live/',import.meta.url);await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000}})
const checks=[],errors=[],writes=[],calls=[]
await context.route('**/*',route=>{
 const request=route.request(),url=new URL(request.url())
 if(url.pathname.startsWith('/api/')){calls.push(url.pathname);if(!['GET','HEAD','OPTIONS'].includes(request.method()))writes.push(url.pathname)}
 return ['GET','HEAD','OPTIONS'].includes(request.method())?route.continue():route.abort()
})
const page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.message))
const check=(name,condition=true)=>{assert(condition,name);checks.push(name)}
const ready=()=>page.waitForFunction(()=>{const n=document.querySelector('.rankings-page');return n?.dataset.ready==='true'&&n.dataset.query===location.search})
try{
 const health=await context.request.get(backend+'/');assert(health.ok());assert.equal((await health.json()).ranking_journal_policy,'owner-rankings.d3.v1')
 const status=await context.request.get(backend+'/api/rankings/status/');assert(status.ok());const source=await status.json()
 const list=await context.request.get(backend+'/api/rankings/');assert(list.ok());const data=await list.json()
 assert.equal(source.snapshot,data.source.snapshot);assert.equal(source.revision,data.source.revision)
 check('source-status-and-public-list-share-version')
 const denied=await context.request.get(backend+'/api/rankings/mine/?mine=plan');check('private-api-requires-authentication',denied.status()===401)
 const invalid=await context.request.get(backend+'/api/rankings/stats/?mine=plan');check('public-statistics-refuse-private-scope',invalid.status()===400)
 await page.goto(origin+'/');await page.locator('#home-rankings-title').waitFor()
 const home=page.locator('.public-home-rankings');check('homepage-has-four-public-entry-links',await home.getByRole('link').count()===4)
 for(const width of [1440,768,390,320]){
  await page.setViewportSize({width,height:1000});await home.scrollIntoViewIfNeeded();check(`homepage-entry-fits-${width}`,await home.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  await page.screenshot({path:fileURLToPath(new URL(`home-${width}.png`,out))})
 }
 await home.getByRole('link',{name:'探索作品数据 ↗',exact:true}).click();await ready();check('homepage-data-link-is-anonymous',new URL(page.url()).searchParams.get('view')==='data')
 await page.goto(origin+'/rankings?view=score&min_votes=500&mine=plan');await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).waitFor()
 check('guest-private-intent-does-not-read-owner-api',!calls.includes('/api/rankings/mine/')&&await page.locator('.ranking-row').count()===0)
 await page.getByRole('button',{name:'浏览公共榜单',exact:true}).click();await ready()
 check('guest-can-return-to-same-public-conditions',new URL(page.url()).searchParams.get('view')==='score'&&new URL(page.url()).searchParams.get('min_votes')==='500')
 const reload=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/rankings/'&&r.request().method()==='GET')
 await page.getByRole('button',{name:'核对最新来源 ↻',exact:true}).click();assert((await reload).ok());await ready()
 const revalidation=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/rankings/status/')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));assert((await revalidation).ok());await ready()
 check('manual-and-focus-source-revalidation-keeps-public-view')
 check('no-browser-errors-or-application-writes',errors.length===0&&writes.length===0)
 await writeFile(new URL('report.json',out),JSON.stringify({checks,errors,writes,source,default_counts:{matching:data.matching_count,eligible:data.eligible_count,count:data.count}},null,2))
 console.log(JSON.stringify({checks:checks.length,errors,writes,source}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),text:(await page.locator('body').innerText()).slice(0,1500)}));throw error}
finally{await browser.close()}
