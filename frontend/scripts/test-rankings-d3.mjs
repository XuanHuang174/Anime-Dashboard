// All writes and authentication target the explicit synthetic loopback API.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const fixture=JSON.parse(await readFile(new URL('../../.tools/rankings-d2-fixtures/d3-session.json',import.meta.url)))
const image=await readFile(new URL('../public/artwork/koisinu-6cf3513aac2f56b6-480.webp',import.meta.url))
const out=new URL('../../.tools/rankings-d3-qa/',import.meta.url);await mkdir(out,{recursive:true})
const origin='http://127.0.0.1:5194',backend='http://127.0.0.1:8073'
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:process.env.D3_TEST_MOTION||'no-preference'})
const checks=[],errors=[],calls=[];let slow=false,failMine=false,newSource=false,failSource=false
await context.route('**/*',async route=>{
 const r=route.request(),url=new URL(r.url())
 if(url.pathname.startsWith('/api/')){
  calls.push({path:url.pathname,method:r.method()})
  if(failMine&&url.pathname==='/api/rankings/mine/')return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"synthetic unavailable"}'})
  if(failSource&&url.pathname==='/api/rankings/status/')return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"synthetic source update"}'})
  const response=await route.fetch({url:backend+url.pathname+url.search})
  if(newSource&&url.pathname==='/api/rankings/status/'){newSource=false;const data=await response.json();data.revision++;return route.fulfill({contentType:'application/json',body:JSON.stringify(data)})}
  if(slow&&url.pathname==='/api/rankings/mine/')await new Promise(resolve=>setTimeout(resolve,800))
  return route.fulfill({response})
 }
 if(!['GET','HEAD','OPTIONS'].includes(r.method()))return route.abort()
 if(url.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:image})
 if(['127.0.0.1','cdn.tailwindcss.com','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(url.hostname))return route.continue()
 return route.abort()
})
const page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message))
const check=(name,condition=true)=>{assert(condition,name);checks.push(name)}
const ready=()=>page.waitForFunction(()=>{const n=document.querySelector('.rankings-page');return n?.dataset.ready==='true'&&n.dataset.query===location.search})
const login=async who=>page.evaluate(tokens=>{localStorage.setItem('anime_journal_access_token',tokens.access);localStorage.setItem('anime_journal_refresh_token',tokens.refresh);window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},fixture.users[who])
const ranks=()=>page.locator('.ranking-ordinal').allTextContents()
try{
 await page.goto(origin+'/rankings?mine=plan');await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).waitFor()
 check('guest-private-intent-has-no-private-reads',!calls.some(c=>c.path==='/api/rankings/mine/'))
 await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).click()
 await page.getByPlaceholder('请输入用户名或注册邮箱').fill(fixture.users.D3SyntheticA.username);await page.getByPlaceholder('请输入密码',{exact:true}).fill('synthetic-d3-only-7c');await page.locator('form button[type=submit]').click();await ready()
 check('real-login-restores-private-ranking-without-record-write',new URL(page.url()).searchParams.get('mine')==='plan'&&!calls.some(c=>c.path.endsWith('/want/')))
 check('private-filter-keeps-public-rank-holes',Number((await ranks())[0])===6)
 await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready()
 check('private-pagination-is-after-top100-filter',await page.locator('.ranking-row').count()===10&&Number((await ranks())[0])===26)
 await page.locator('.ranking-cover').nth(4).click();await page.locator('.discovery-detail-hero').waitFor();await page.getByRole('link',{name:'← 返回榜单与数据',exact:true}).click();await ready()
 check('private-detail-returns-to-scope-page',new URL(page.url()).searchParams.get('mine')==='plan'&&new URL(page.url()).searchParams.get('page')==='2')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForURL(url=>!url.searchParams.has('page'));await ready()
 check('focus-revalidates-source-and-private-membership',Number((await ranks())[0])===6)
 await page.locator('.rec-curation-entry').first().waitFor();await page.locator('.rec-curation-entry').first().click();await page.getByRole('dialog').waitFor()
 const reads=calls.filter(c=>c.path==='/api/rankings/mine/').length
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(150)
 check('refresh-waits-for-active-two-step-dialog',await page.getByRole('dialog').count()===1&&calls.filter(c=>c.path==='/api/rankings/mine/').length===reads)
 await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();await ready()
 await page.getByLabel('私人观看范围',{exact:true}).selectOption('completed');await ready();await page.locator('.rec-curation-entry').first().waitFor()
 const identity=Number(await page.locator('.ranking-row').first().getAttribute('data-work-id'))
 const journal=await context.request.get(`${backend}/api/discovery/journal/?ids=${identity}`,{headers:{Authorization:`Bearer ${fixture.users.D3SyntheticA.access}`}})
 const recordId=(await journal.json()).results[0].record_id
 const ownRecord=async()=>{const r=await context.request.get(`${backend}/api/records/${recordId}/`,{headers:{Authorization:`Bearer ${fixture.users.D3SyntheticA.access}`}});assert(r.ok());return r.json()}
 const before=await ownRecord()
 await page.locator('.rec-curation-entry').first().click();await page.getByRole('button',{name:'核对私人记录并选片单',exact:true}).click()
 await page.getByLabel('收录方式',{exact:true}).selectOption('new');await page.getByLabel('片单名称',{exact:true}).fill('D3 合成榜单片单')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(150)
 check('two-step-collection-survives-deferred-refresh',await page.getByLabel('片单名称',{exact:true}).inputValue()==='D3 合成榜单片单')
 await page.getByRole('button',{name:'确认收录 1 部作品',exact:true}).click();await page.getByText('目标片单：D3 合成榜单片单',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭片单面板',exact:true}).click();await ready()
 const after=await ownRecord();for(const field of ['watch_status','personal_score','review'])assert.deepEqual(after[field],before[field])
 check('collecting-existing-completed-record-preserves-private-fields')
 await page.locator('.rec-plan-entry').first().waitFor();await page.locator('.rec-plan-entry').first().click();await page.getByRole('button',{name:'核对手账并安排',exact:true}).click();await page.waitForURL(/\/dashboard/);await page.locator('.watch-plan-panel').waitFor()
 check('plan-handoff-preserves-completed-record',(await ownRecord()).watch_status===before.watch_status)
 await page.goto(origin+'/rankings?mine=uncollected');await ready()
 const chosen=await page.locator('.ranking-row').first().getAttribute('data-work-id')
 await page.locator('.ranking-row').first().locator('.discovery-want').waitFor();await page.locator('.ranking-row').first().locator('.discovery-want').click()
 await page.waitForFunction(id=>!document.querySelector(`[data-work-id="${id}"]`),chosen);await ready()
 check('want-write-refreshes-private-filter-without-reranking',Number((await ranks())[0])===37)
 check('want-write-targets-only-synthetic-work',calls.some(c=>c.method==='POST'&&c.path===`/api/discovery/${chosen}/want/`))
 await page.getByRole('button',{name:'数据探索',exact:true}).click();await ready()
 check('statistics-remain-public-and-drop-private-scope',!new URL(page.url()).searchParams.has('mine')&&await page.locator('.ranking-sample h3').innerText().then(t=>t.includes('131')))
 await page.goto(origin+'/rankings?mine=plan');await ready()
 for(const width of [1440,768,390,320]){
  await page.setViewportSize({width,height:1000});check(`private-responsive-${width}`,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await page.screenshot({path:fileURLToPath(new URL(`private-${width}.png`,out))})
 }
 await page.setViewportSize({width:1440,height:1000})
 slow=true;await page.getByLabel('私人观看范围',{exact:true}).selectOption('completed');await page.waitForTimeout(90);await login('D3SyntheticB');slow=false;await ready();await page.waitForTimeout(900)
 check('late-owner-response-cannot-cross-account',await page.locator('.ranking-row').count()===0)
 await page.getByLabel('私人观看范围',{exact:true}).selectOption('plan');await ready()
 check('other-owner-has-only-own-records',Number((await ranks())[0])===51&&await page.locator('.ranking-row').count()===5)
 failMine=true;await page.reload();await page.getByRole('alert').waitFor()
 check('private-failure-never-falls-back-to-public',await page.locator('.ranking-row').count()===0);failMine=false
 await page.getByRole('button',{name:'重新读取当前条件',exact:true}).click();await ready()
 await page.getByLabel('私人观看范围',{exact:true}).selectOption('');await ready();await page.getByRole('button',{name:'下一页 →',exact:true}).click();await ready()
 newSource=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForURL(url=>!url.searchParams.has('page'));await ready()
 check('source-switch-clears-page-and-proof-preserves-board',!new URL(page.url()).searchParams.has('context')&&await page.locator('.rankings-update-notice').count()===1)
 failSource=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('alert').waitFor()
 check('pending-source-refresh-removes-stale-results',await page.locator('.ranking-row').count()===0);failSource=false
 await page.getByRole('button',{name:'重新读取当前条件',exact:true}).click();await ready()
 await page.getByLabel('私人观看范围',{exact:true}).selectOption('plan');await ready()
 await page.evaluate(()=>{localStorage.removeItem('anime_journal_access_token');localStorage.removeItem('anime_journal_refresh_token');window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))});await page.getByRole('link',{name:'登录后继续 ↗',exact:true}).waitFor()
 check('logout-removes-private-results',await page.locator('.ranking-row').count()===0)
 await page.goto(origin+'/');await page.locator('#home-rankings-title').waitFor();const home=page.locator('.public-home-rankings')
 for(const width of [1440,390,320]){await page.setViewportSize({width,height:1000});check(`homepage-entry-responsive-${width}`,await home.evaluate(n=>n.scrollWidth<=n.clientWidth+1))}
 await home.getByRole('link',{name:'探索作品数据 ↗',exact:true}).click();await ready()
 check('homepage-opens-exploration-without-authentication',new URL(page.url()).searchParams.get('view')==='data')
 await page.getByRole('link',{name:'本季与放送',exact:true}).click();await page.locator('.season-page').waitFor();await page.getByRole('link',{name:'榜单与数据',exact:true}).click();await ready()
 check('season-and-rankings-navigation-connects',new URL(page.url()).pathname==='/rankings')
 check('no-page-errors',errors.length===0)
 await writeFile(new URL('report.json',out),JSON.stringify({checks,errors,calls},null,2));console.log(JSON.stringify({checks:checks.length,errors}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),text:(await page.locator('body').innerText()).slice(0,2400)}));throw error}
finally{await browser.close()}
