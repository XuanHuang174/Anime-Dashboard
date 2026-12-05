// Real writes target the explicit synthetic loopback API only.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const fixture=JSON.parse(await readFile(new URL('../../.tools/season-c3-fixture.json',import.meta.url)))
const dates=JSON.parse(await readFile(new URL('../../.tools/season-c2-fixture.json',import.meta.url)))
const image=await readFile(new URL('../public/artwork/koisinu-6cf3513aac2f56b6-480.webp',import.meta.url))
const out=new URL('../../.tools/season-c3-qa/',import.meta.url);await mkdir(out,{recursive:true})
const origin='http://127.0.0.1:5194',backend='http://127.0.0.1:8073'
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:process.env.C3_TEST_MOTION||'no-preference'})
const checks=[],errors=[],calls=[];let failMine=false,slowMine=false,expire=false
await context.route('**/*',async route=>{
 const r=route.request(),url=new URL(r.url())
 if(url.pathname.startsWith('/api/')){
  if(expire&&['/api/season/mine/','/api/user/profile/','/api/token/refresh/','/api/discovery/journal/'].includes(url.pathname))return route.fulfill({status:401,contentType:'application/json',body:'{"detail":"合成登录已失效"}'})
  if(failMine&&url.pathname==='/api/season/mine/')return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"合成私人资料暂不可用"}'})
  const response=await route.fetch({url:backend+url.pathname+url.search});calls.push({path:url.pathname,method:r.method(),status:response.status()})
  if(slowMine&&url.pathname==='/api/season/mine/')await new Promise(resolve=>setTimeout(resolve,900))
  return route.fulfill({response})
 }
 if(url.hostname==='media.example.test'){
  if(url.pathname.endsWith('1902500004.jpg'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"><rect width="800" height="200" fill="#4ecdc4"/><circle cx="400" cy="100" r="90" fill="#ffe66d"/></svg>'})
  if(url.pathname.endsWith('1902500005.jpg'))return route.fulfill({status:404,contentType:'text/plain',body:'not found'})
  return route.fulfill({contentType:'image/webp',body:image})
 }
 if(['127.0.0.1','cdn.tailwindcss.com','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(url.hostname))return route.continue()
 assert(['GET','HEAD','OPTIONS'].includes(r.method()),'No external writes');return route.abort()
})
const page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message))
const ready=()=>page.waitForFunction(()=>document.querySelector('.season-grid')&&!document.querySelector('.season-loading'))
const check=(name,condition=true)=>{assert(condition,name);checks.push(name)}
const card=i=>page.locator(`.season-card[data-work-id="${1902500000+i}"]`).first()
const login=async who=>page.evaluate(tokens=>{localStorage.setItem('anime_journal_access_token',tokens.access);localStorage.setItem('anime_journal_refresh_token',tokens.refresh);window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},fixture.users[who])
const privateGet=async suffix=>{const r=await context.request.get(backend+suffix,{headers:{Authorization:`Bearer ${fixture.users.owner.access}`}});assert(r.ok());return r.json()}
const ownerBefore=await privateGet(`/api/records/${fixture.records['2']}/`)
try{
 await page.goto(origin+'/season?mine=active');await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).waitFor()
 check('guest-private-intent-never-queries-private-api',!calls.some(c=>c.path==='/api/season/mine/'))
 await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).click();await page.getByPlaceholder('请输入用户名或注册邮箱').fill(fixture.users.owner.username);await page.getByPlaceholder('请输入密码',{exact:true}).fill('C3-local-synthetic-only')
 await page.locator('form button[type="submit"]').click();await ready()
 check('real-login-returns-to-private-quarter-without-automatic-record-write',new URL(page.url()).searchParams.get('mine')==='active'&&!calls.some(c=>c.path.endsWith('/want/')))
 check('private-filter-counts-entire-quarter',await page.locator('.season-results-heading').innerText().then(t=>t.includes('26 部')))
 await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready();check('private-second-page-has-two-records',await page.locator('.season-grid').first().locator('.season-card').count()===2)
 const last=page.locator('.season-grid').first().locator('.season-card').last();await last.locator('.season-cover').click();await page.locator('.discovery-detail-hero').waitFor();await page.getByRole('link',{name:'← 返回本季与放送',exact:true}).click();await ready()
 check('private-detail-return-preserves-scope-page',new URL(page.url()).searchParams.get('mine')==='active'&&new URL(page.url()).searchParams.get('page')==='2')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForURL(url=>!url.searchParams.has('page'));await ready();await page.waitForFunction(()=>{const h=document.querySelector('.season-results-heading').getBoundingClientRect(),n=document.querySelector('.public-site-nav').getBoundingClientRect();return h.top>=n.height&&h.top<=n.height+34});check('private-focus-refresh-keeps-scope-and-reveals-first-result')
 await page.goto(origin+'/season?mine=active');await ready();await card(4).locator('img.is-loaded').waitFor();await card(5).getByText('海报待补充',{exact:true}).waitFor()
 for(const view of ['season','week']){
  await page.goto(origin+`/season?view=${view}${view==='week'?'&day=5':''}`);await ready();await page.locator('.season-card .rec-plan-entry').first().waitFor()
  for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:1000});await page.locator('.season-card img.is-loaded').first().waitFor();await page.locator('.season-results-heading').evaluate(n=>n.scrollIntoView({block:'start',behavior:'instant'}))
   check(`filled-posters-${view}-${width}`,await page.locator('.season-card').evaluateAll(nodes=>nodes.every(n=>{const a=n.querySelector('.season-cover'),p=a.querySelector('.discovery-poster'),img=p.querySelector('img'),ar=a.getBoundingClientRect(),pr=p.getBoundingClientRect(),nr=n.getBoundingClientRect();return Math.abs(ar.height-pr.height)<1&&Math.abs(ar.height-(nr.height-4))<1&&(!img||getComputedStyle(img).objectFit==='cover')})))
   check(`no-horizontal-overflow-${view}-${width}`,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
   if(view==='week'&&width===1440)check('weekly-poster-share-increased',await page.locator('.season-card').first().evaluate(n=>n.querySelector('.season-cover').getBoundingClientRect().width/n.getBoundingClientRect().width>.32))
   await page.screenshot({path:fileURLToPath(new URL(`${view}-${width}.png`,out))})
  }
 }
 await page.setViewportSize({width:1440,height:1000});await page.goto(origin+'/season?mine=completed');await ready();await card(2).getByRole('button',{name:/收录到私人片单/}).waitFor()
 await card(2).getByRole('button',{name:/收录到私人片单/}).click();await page.getByRole('button',{name:'核对私人记录并选片单',exact:true}).click();await page.getByLabel('收录方式',{exact:true}).selectOption('new');await page.getByLabel('片单名称',{exact:true}).fill('C3 已有记录片单')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(200);check('private-refresh-does-not-close-or-reset-active-dialog',await page.getByLabel('片单名称',{exact:true}).inputValue()==='C3 已有记录片单')
 await page.getByRole('button',{name:'确认收录 1 部作品',exact:true}).click();await page.getByText('目标片单：C3 已有记录片单',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭片单面板',exact:true}).click();await ready();check('private-filter-can-collect-existing-record-without-losing-modal')
 await card(2).locator('.rec-plan-entry').click();await page.getByRole('button',{name:'核对手账并安排',exact:true}).click();await page.waitForURL(/\/dashboard/);await page.locator('.watch-plan-panel').waitFor();check('private-filter-plan-handoff-keeps-existing-completed-status')
 await page.goto(origin+'/season?sort=popular');await ready();await card(31).locator('.discovery-want').waitFor()
 await card(31).locator('.discovery-want').click();await card(31).locator('.discovery-owned').waitFor();check('want-persists-and-stays-separate-from-plan',calls.some(c=>c.path==='/api/discovery/1902500031/want/'&&c.status===201))
 await page.getByLabel('私人观看范围',{exact:true}).selectOption('plan');await ready();check('new-want-appears-in-server-filter',await card(31).count()===1)
 await page.goto(origin+'/season?sort=popular');await ready();await card(32).locator('.rec-plan-entry').waitFor();const beforeCancel=calls.filter(c=>c.method==='POST').length
 await card(32).locator('.rec-plan-entry').click();await page.getByRole('button',{name:'取消',exact:true}).click();check('cancel-plan-creates-nothing',calls.filter(c=>c.method==='POST').length===beforeCancel)
 await card(32).locator('.rec-plan-entry').click();await page.getByRole('button',{name:'加入想看并安排',exact:true}).click();await page.waitForURL(/\/dashboard/)
 const panel=page.locator('.watch-plan-panel');await panel.waitFor();if(!await panel.getByLabel('观看优先级',{exact:true}).count())await panel.getByRole('button',{name:'加入观看计划',exact:true}).click()
 await panel.getByLabel('观看优先级',{exact:true}).selectOption('2');await panel.getByLabel('计划备注',{exact:true}).fill('C3 明确保存的合成观看计划');await panel.getByRole('button',{name:'保存观看安排',exact:true}).click();await panel.getByText('观看安排已保存。',{exact:true}).waitFor();check('season-plan-saves-in-existing-private-workspace')
 await page.goto(origin+'/season?sort=popular');await ready();await card(30).getByRole('button',{name:/收录到私人片单/}).waitFor();await card(30).getByRole('button',{name:/收录到私人片单/}).click();await page.getByRole('button',{name:'加入想看并选片单',exact:true}).click()
 await page.getByLabel('收录方式',{exact:true}).selectOption('new');await page.getByLabel('片单名称',{exact:true}).fill('C3 本季合成片单');await page.getByRole('button',{name:'确认收录 1 部作品',exact:true}).click();await page.getByText('目标片单：C3 本季合成片单',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭片单面板',exact:true}).click();check('season-collects-through-real-private-curation')
 check('existing-status-rating-review-untouched',JSON.stringify(ownerBefore)===JSON.stringify(await privateGet(`/api/records/${fixture.records['2']}/`)))
 await page.goto(origin+`/season?year=${dates.next_year}&quarter=${dates.next_quarter}&mine=active`);await page.getByText('这一页暂没有匹配作品。',{exact:true}).waitFor();check('future-private-empty-is-not-current-quarter-data',await page.locator('.season-card').count()===0)
 await page.goto(origin+'/season?mine=active');await ready();failMine=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('button',{name:'重新读取',exact:true}).waitFor();check('private-read-failure-never-becomes-unfiltered-results',await page.locator('.season-card').count()===0)
 failMine=false;await page.getByRole('button',{name:'重新读取',exact:true}).click();await ready();check('private-read-retry-recovers')
 await login('owner');slowMine=true;await page.reload();await page.waitForTimeout(150);await login('other');await ready();await page.waitForTimeout(1000);check('late-response-cannot-show-previous-owner-records',await page.locator('.season-grid').first().locator('.season-card').count()===1);slowMine=false
 expire=true;await page.reload();await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).waitFor();check('expired-session-keeps-private-intent-without-data',new URL(page.url()).searchParams.get('mine')==='active'&&await page.locator('.season-card').count()===0);expire=false
 await page.getByRole('button',{name:'浏览全部作品',exact:true}).click();await ready();check('guest-can-continue-public-browsing')
 check('no-browser-runtime-errors',errors.length===0)
 console.log(JSON.stringify({checks:checks.length,errors}))
}catch(error){await page.screenshot({path:fileURLToPath(new URL('failure.png',out))});console.log(JSON.stringify({checks,errors,url:page.url(),text:(await page.locator('body').innerText()).slice(0,1600)}));throw error}
finally{await writeFile(new URL(`report-${process.env.C3_TEST_MOTION||'normal'}.json`,out),JSON.stringify({checks,errors,calls},null,2));await browser.close()}
