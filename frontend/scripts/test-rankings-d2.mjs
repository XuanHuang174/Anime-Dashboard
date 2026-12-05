import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin=process.env.D2_ORIGIN||'http://127.0.0.1:5194',backend='http://127.0.0.1:8073',live=!!process.env.D2_ORIGIN
const image=await readFile(new URL('../public/artwork/koisinu-6cf3513aac2f56b6-480.webp',import.meta.url))
const tokens=live?null:JSON.parse(await readFile(new URL('../../.tools/rankings-d2-fixtures/session.json',import.meta.url)))
const out=new URL(`../../.tools/rankings-d2-${live?'live':'qa'}/`,import.meta.url);await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true,channel:'msedge'}),checks=[],errors=[],writes=[]
let active,conflict=false,unavailable=false,delay=false
try{
 for(const member of live?[false]:[false,true]){
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:member?'reduce':'no-preference'})
  if(member)await context.addInitScript(t=>{localStorage.setItem('anime_journal_access_token',t.access);localStorage.setItem('anime_journal_refresh_token',t.refresh)},tokens)
  await context.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url())
   if(url.pathname.startsWith('/api/')){
    if(!['GET','HEAD','OPTIONS'].includes(r.method())){writes.push(r.url());return route.abort()}
    if(live)return route.continue()
    if(url.pathname.startsWith('/api/rankings/')){
     if(delay)await new Promise(resolve=>setTimeout(resolve,650))
     if(conflict&&url.searchParams.has('page')){conflict=false;return route.fulfill({status:409,contentType:'application/json',body:'{"detail":"changed"}'})}
     if(unavailable)return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"unavailable"}'})
    }
    return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
   }
   if(!['GET','HEAD','OPTIONS'].includes(r.method()))return route.abort()
   if(url.hostname==='media.example.test')return url.pathname.endsWith('1902600005.jpg')?route.fulfill({status:404,contentType:'text/plain',body:'missing'}):route.fulfill({status:200,contentType:'image/webp',body:image})
   if(live||['127.0.0.1','cdn.tailwindcss.com','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(url.hostname))return route.continue()
   return route.abort()
  })
  const page=await context.newPage();active=page;page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(e.message))
  const ready=()=>page.waitForFunction(()=>{const root=document.querySelector('.rankings-page');return root?.dataset.ready==='true'&&root.dataset.query===location.search&&document.querySelector('.rankings-source')})
  const positioned=()=>page.waitForFunction(()=>{const r=document.querySelector('.rankings-results-heading').getBoundingClientRect(),n=document.querySelector('.public-site-nav').getBoundingClientRect();return r.top>=n.height&&r.top<=n.height+40})
  const goto=async query=>{await page.goto(origin+'/rankings'+query);await ready()}
  await goto('');assert.equal(await page.locator('.ranking-row').count(),20)
  assert.equal(await page.locator('.ranking-ordinal').first().innerText(),'01')
  if(member){
   await page.getByRole('button',{name:/加入想看$/}).first().waitFor()
   await page.locator('.discovery-action-menu summary').first().click();await page.getByRole('button',{name:/^安排.+观看计划$/}).first().click();await page.getByRole('dialog').waitFor()
   await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click()
   await page.locator('.discovery-action-menu summary').first().click();await page.getByRole('button',{name:/收录到私人片单$/}).first().click();await page.getByRole('dialog').waitFor()
   await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click()
   checks.push('plan-and-curation-open-cancel-without-writes')
  }
  checks.push(`merit-public-and-journal-read-${member}`)
  for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:1000})
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width)
   const cover=page.locator('.ranking-cover').first();await cover.scrollIntoViewIfNeeded()
   const fill=await cover.evaluate(el=>{const p=el.querySelector('.discovery-poster'),a=el.getBoundingClientRect(),b=p.getBoundingClientRect();return Math.abs(a.height-b.height)<2})
   assert(fill,'full-height poster '+width)
   if(!member)await page.screenshot({path:fileURLToPath(new URL(`merit-${width}.png`,out))})
   checks.push(`filled-responsive-${member}-${width}`)
  }
  await page.setViewportSize({width:1440,height:1000})
  await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();await positioned()
  assert.equal(new URL(page.url()).searchParams.get('page'),'2');assert(new URL(page.url()).searchParams.get('context'))
  assert.equal(await page.locator('.ranking-ordinal').first().innerText(),'21')
  const card=page.locator('.ranking-row').nth(10);await card.scrollIntoViewIfNeeded();await page.waitForTimeout(120);const y=await page.evaluate(()=>scrollY)
  await card.locator('.ranking-cover').click();await page.locator('.discovery-detail-hero').waitFor()
  await page.getByRole('link',{name:'← 返回榜单与数据',exact:true}).first().click();await ready();await page.waitForTimeout(250)
  assert.equal(new URL(page.url()).searchParams.get('page'),'2');assert(Math.abs(await page.evaluate(()=>scrollY)-y)<10)
  checks.push(`signed-pages-and-detail-position-${member}`)
  await page.getByRole('button',{name:'评分榜',exact:true}).click();await ready();await positioned()
  await page.getByRole('button',{name:'更多筛选 ＋',exact:true}).click();await page.getByRole('combobox',{name:'评分人数',exact:true}).selectOption('1000');await ready()
  await page.getByRole('button',{name:'关注榜',exact:true}).click();await ready()
  assert.equal(await page.getByRole('combobox',{name:'评分人数',exact:true}).inputValue(),'0')
  assert(await page.locator('.ranking-interest').count()>0)
  checks.push(`score-threshold-follow-switch-${member}`)
  await page.getByRole('button',{name:'数据探索',exact:true}).click();await ready();await positioned()
  const n=Number((await page.locator('.ranking-sample h3').innerText()).replace(/[^0-9]/g,''))
  if(!live)assert.equal(n,131)
  assert(n>100)
  await page.getByRole('combobox',{name:'统计样本',exact:true}).selectOption('eligible');await ready()
  await page.getByRole('combobox',{name:'榜单条件参照',exact:true}).selectOption('merit');await ready()
  if(!live)assert.equal(Number((await page.locator('.ranking-sample h3').innerText()).replace(/[^0-9]/g,'')),130)
  await page.getByRole('combobox',{name:'统计样本',exact:true}).selectOption('all');await ready()
  await page.locator('.workspace-chart-tabs').getByRole('button',{name:'题材',exact:true}).click()
  const topic=page.locator('.workspace-data-bars button').first()
  const label=await topic.getAttribute('aria-label'),expected=Number(label.match(/：([0-9]+)/)[1])
  await topic.click();await ready()
  assert.equal(Number((await page.locator('.rankings-results-heading>span').innerText()).split(' ')[0].replaceAll(',','')),expected)
  assert(new URL(page.url()).searchParams.get('tag'))
  await page.getByRole('button',{name:'清除图表条件 ×',exact:true}).click();await ready()
  assert.equal(Number((await page.locator('.rankings-results-heading>span').innerText()).split(' ')[0].replaceAll(',','')),n)
  checks.push(`full-cohort-sample-and-topic-drill-${member}`)
  await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();await positioned()
  assert.equal(new URL(page.url()).searchParams.get('page'),'2')
  assert.equal(Number((await page.locator('.rankings-results-heading>span').innerText()).split(' ')[0].replaceAll(',','')),n)
  await page.locator('button[data-ranking-section=source]').click()
  const sampleCard=page.locator('.ranking-row').nth(3);await sampleCard.scrollIntoViewIfNeeded();await page.waitForTimeout(100);const sampleY=await page.evaluate(()=>scrollY)
  await sampleCard.locator('.ranking-cover').click();await page.locator('.discovery-detail-hero').waitFor()
  await page.getByRole('link',{name:'← 返回榜单与数据',exact:true}).first().click();await ready();await page.waitForTimeout(250)
  assert.equal(await page.locator('button[data-ranking-section=source]').getAttribute('aria-expanded'),'true')
  assert(Math.abs(await page.evaluate(()=>scrollY)-sampleY)<10)
  checks.push(`exploration-pagination-and-expanded-chart-return-${member}`)
  await page.getByRole('button',{name:'数据概览',exact:true}).click();await ready();await page.getByRole('button',{name:/^尚无有效评分 /}).click();await ready()
  assert.equal(new URL(page.url()).searchParams.get('score_band'),'unrated')
  assert(await page.locator('.ranking-copy .discovery-rating').first().innerText().then(t=>t.includes('暂无评分')))
  checks.push(`unrated-is-not-low-score-${member}`)
  if(!live){
   await page.getByRole('button',{name:'清除图表条件 ×',exact:true}).click();await ready()
   await page.getByRole('button',{name:'数据概览',exact:true}).click();await ready();await page.getByRole('button',{name:'年份',exact:true}).click()
   const year=page.getByRole('button',{name:/^2020：/}),count=Number((await year.getAttribute('aria-label')).match(/：([0-9]+)/)[1])
   await year.click();await ready();assert.equal(Number((await page.locator('.rankings-results-heading>span').innerText()).split(' ')[0].replaceAll(',','')),count)
   checks.push(`year-drill-matches-full-year-cohort-${member}`)
  }
  for(const width of [390,320]){
   await page.setViewportSize({width,height:1000});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'data overflow '+width)
  }
  await page.setViewportSize({width:1440,height:1000})
  if(!live){
   await goto('?view=data&data_mode=works&year=2027&release=all');assert.equal(await page.locator('.ranking-row').count(),1)
   await page.getByRole('button',{name:'口碑榜',exact:true}).click();await ready();assert.equal(await page.locator('.ranking-row').count(),0)
   checks.push(`future-only-in-unrestricted-exploration-${member}`)
   await goto('?view=score&tag=日常');conflict=true
   await page.getByRole('button',{name:'下一页 →',exact:true}).click();await page.getByRole('alert').waitFor()
   await page.getByRole('button',{name:'重新读取当前条件',exact:true}).click();await ready()
   assert.equal(new URL(page.url()).searchParams.get('tag'),'日常');assert(!new URL(page.url()).searchParams.has('page'))
   unavailable=true;await page.reload();await page.getByRole('alert').waitFor();assert.equal(await page.locator('.ranking-row').count(),0);unavailable=false
   await page.getByRole('button',{name:'重新读取当前条件',exact:true}).click();await ready()
   checks.push(`version-expiry-and-source-failure-${member}`)
   delay=true;await page.getByRole('button',{name:'关注榜',exact:true}).click();await page.mouse.wheel(0,140);await page.waitForTimeout(80);const manual=await page.evaluate(()=>scrollY)
   await ready();await page.waitForTimeout(100);assert(Math.abs(await page.evaluate(()=>scrollY)-manual)<10);delay=false
   checks.push(`manual-scroll-cancels-late-jump-${member}`)
   await page.goto(origin+'/rankings?view=follow&min_votes=100');await page.getByRole('alert').waitFor();assert.equal(await page.locator('.ranking-row').count(),0)
   await page.getByRole('button',{name:'恢复默认',exact:true}).click();await ready()
  }
  await context.close()
 }
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
 await writeFile(new URL('report.json',out),JSON.stringify({checks,errors,writes},null,2))
 console.log(JSON.stringify({checks:checks.length,errors,writes}))
}catch(error){console.log(JSON.stringify({checks,errors,url:active?.url(),text:(await active?.locator('body').innerText())?.slice(0,2200)}));throw error}
finally{await browser.close()}
