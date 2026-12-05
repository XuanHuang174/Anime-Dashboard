import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin='http://127.0.0.1:5194',backend='http://127.0.0.1:8073'
const fixture=JSON.parse(await readFile(new URL('../../.tools/season-c2-fixture.json',import.meta.url)))
const sessions=JSON.parse(await readFile(new URL('../../.tools/homepage-a3-fixture.json',import.meta.url)))
const image=await readFile(new URL('../public/artwork/koisinu-6cf3513aac2f56b6-480.webp',import.meta.url))
const out=new URL('../../.tools/season-c2-qa/',import.meta.url);await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true,channel:'msedge'}),checks=[],errors=[]
let active,delay=false,conflict=false
try{
 for(const member of [false,true]){
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:member?'reduce':'no-preference'})
  if(member)await context.addInitScript(tokens=>{localStorage.setItem('anime_journal_access_token',tokens.access);localStorage.setItem('anime_journal_refresh_token',tokens.refresh)},sessions.users.A3PrivateReader)
  await context.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url())
   if(url.pathname.startsWith('/api/')){
    assert(['GET','HEAD','OPTIONS'].includes(r.method()),'C2 browse is read-only')
    if(url.pathname==='/api/season/'&&delay)await new Promise(resolve=>setTimeout(resolve,650))
    if(url.pathname==='/api/season/'&&conflict&&url.searchParams.has('page')){conflict=false;return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({detail:'本机模拟资料变化，请重新读取。'})})}
    return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
   }
   if(url.hostname==='media.example.test')return route.fulfill({status:url.pathname.endsWith('1902500005.jpg')?404:200,contentType:'image/webp',body:image})
   if(['127.0.0.1','cdn.tailwindcss.com','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(url.hostname))return route.continue()
   return route.abort()
  })
  const page=await context.newPage();active=page;page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message))
  const ready=()=>page.waitForFunction(()=>document.querySelector('.season-grid')&&!document.querySelector('.season-loading'))
  const positioned=()=>page.waitForFunction(()=>{const r=document.querySelector('.season-results-heading').getBoundingClientRect(),n=document.querySelector('.public-site-nav').getBoundingClientRect();return r.top>=n.height&&r.top<=n.height+34})
  await page.goto(origin+'/season');await ready()
  assert.equal(await page.locator('.season-grid').first().locator('.season-card').count(),24)
  assert.equal(await page.getByText('C2 不应公开',{exact:true}).count(),0)
  assert(await page.getByText('C2 本季作品 01',{exact:true}).count())
  await page.locator('.season-cover img.is-loaded').first().waitFor()
  checks.push(`season-includes-low-votes-and-held-public-work-${member}`)
  for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:1000})
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width)
   if(!member)await page.screenshot({path:fileURLToPath(new URL(`catalog-${width}.png`,out))})
   checks.push(`responsive-${member}-${width}`)
  }
  await page.setViewportSize({width:1440,height:1000})
  await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();await positioned()
  assert(new URL(page.url()).searchParams.get('snapshot'))
  checks.push(`signed-page-reveals-results-${member}`)
  const card=page.locator('.season-grid').first().locator('.season-card').last()
  await card.scrollIntoViewIfNeeded();await page.waitForTimeout(80);const y=await page.evaluate(()=>scrollY)
  await card.locator('.season-cover').click();await page.locator('.discovery-detail-hero').waitFor()
  await page.getByRole('link',{name:'← 返回本季与放送',exact:true}).click();await ready();await page.waitForTimeout(250)
  assert.equal(new URL(page.url()).searchParams.get('page'),'2')
  assert(Math.abs(await page.evaluate(()=>scrollY)-y)<8)
  checks.push(`detail-returns-to-season-page-and-position-${member}`)
  await page.goto(origin+'/season');await ready();conflict=true
  await page.getByRole('button',{name:'下一页 →',exact:true}).click();await page.getByRole('button',{name:'重新读取',exact:true}).waitFor()
  await page.getByRole('button',{name:'重新读取',exact:true}).click();await ready()
  assert(!new URL(page.url()).searchParams.has('snapshot')&&!new URL(page.url()).searchParams.has('page'))
  checks.push(`conflict-refresh-clears-expired-page-not-filters-${member}`)
  await page.goto(`${origin}/season?year=${fixture.next_year}&quarter=${fixture.next_quarter}`);await ready()
  assert(await page.getByText('C2 下季预告',{exact:true}).count())
  await page.getByRole('button',{name:'本周放送',exact:true}).click()
  await page.getByText('这一季暂没有可用的本周参考表。',{exact:true}).waitFor()
  assert.equal(await page.locator('.season-card').count(),0)
  await page.getByRole('button',{name:'查看当季星期表',exact:true}).click();await ready();await positioned()
  assert(await page.locator('.season-card-weekday').first().innerText().then(t=>t.includes('时刻待确认')))
  await page.getByRole('button',{name:/^周一/}).click();await ready();await positioned()
  checks.push(`future-quarter-never-reuses-current-week-and-weekdays-are-explicit-${member}`)
  await page.goto(origin+'/season');await ready();delay=true
  await page.getByRole('button',{name:'下一季度',exact:true}).click();await page.mouse.wheel(0,160);await page.waitForTimeout(60);const manual=await page.evaluate(()=>scrollY)
  await ready();await page.waitForTimeout(100)
  assert(Math.abs(await page.evaluate(()=>scrollY)-manual)<8)
  checks.push(`manual-scroll-cancels-delayed-result-jump-${member}`);delay=false
  await context.close()
 }
 assert.deepEqual(errors,[])
 await writeFile(new URL('report.json',out),JSON.stringify({checks,errors},null,2))
 console.log(JSON.stringify({checks:checks.length,errors}))
}catch(error){console.log(JSON.stringify({checks,errors,url:active?.url(),text:(await active?.locator('body').innerText())?.slice(0,2200)}));throw error}
finally{await browser.close()}
