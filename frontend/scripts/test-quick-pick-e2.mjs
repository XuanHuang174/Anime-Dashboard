import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5195',backend='http://127.0.0.1:8074'
const f=JSON.parse(await readFile('../.tools/quick-pick-e2-fixture.json','utf8'))
assert.match(f.username,/^quick-pick-e2-/)
const browser=await chromium.launch({channel:'msedge',headless:true})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
const page=await context.newPage();page.setDefaultTimeout(15000)
await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===base&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+u.pathname+u.search})});return route.continue()})
const errors=[],reads=[],writes=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{const u=new URL(r.url());if(u.origin!==base||!u.pathname.startsWith('/api/'))return;if(u.pathname.startsWith('/api/quick-pick/')&&!u.pathname.includes('/options/'))reads.push(u.pathname);if(r.method()==='POST')writes.push(u.pathname)})
const btn=name=>page.getByRole('button',{name,exact:true}),cards=()=>page.locator('.pick-card')
const names=()=>page.locator('.pick-card h3').allTextContents()
const choose=async()=>{const response=page.waitForResponse(r=>r.url().includes('/api/quick-pick/')&&!r.url().includes('/options/'));await btn('帮我选三部').click();assert.equal((await response).status(),200);await cards().first().waitFor()}
const tag=async value=>{await btn('选片题材').click();await page.getByLabel('搜索题材',{exact:true}).fill(value);await page.getByRole('option',{name:value,exact:true}).click()}
await mkdir('../.tools/quick-pick-e2-qa',{recursive:true})
try{
  await page.goto(base+'/pick');await btn('帮我选三部').waitFor();assert.equal(reads.length,0);assert.equal(await cards().count(),0)
  assert.equal(await page.locator('option[value=mine]').evaluate(el=>el.disabled),true)
  await choose();assert.equal(await cards().count(),3);const all=[...await names()]
  for(const size of [3,2]){await btn('换一组').click();await page.waitForFunction(n=>document.querySelectorAll('.pick-card').length===n,size);await page.getByText(new RegExp(`本次已浏览 ${size===3?6:8} 部`)).waitFor();all.push(...await names())}
  assert.equal(new Set(all).size,8);assert.equal(await btn('换一组').count(),0)
  await tag('科幻');await page.getByLabel('作品形式',{exact:true}).selectOption('TV');await page.getByText(/条件已修改/).waitFor()
  await btn('帮我选三部').click();await page.getByRole('heading',{name:'这次没有匹配的作品',exact:true}).waitFor();assert.equal(await cards().count(),0)
  await btn('清空题材与形式').click();await choose()
  const before=await names();await page.locator('.pick-card .pick-actions>a').first().click();await page.getByRole('link',{name:'← 返回帮我选一部',exact:true}).click();await cards().first().waitFor();assert.deepEqual(await names(),before)
  await tag('日常');await page.getByLabel('作品形式',{exact:true}).selectOption('TV');await choose()
  for(const [width,height] of [[320,568],[390,740],[768,1000],[1440,1000]]){
    await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:width===390?'reduce':'no-preference'})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await page.screenshot({path:`../.tools/quick-pick-e2-qa/selection-${width}.png`,fullPage:true})
  }
  assert.deepEqual(writes,[])
  await page.evaluate(f=>{localStorage.setItem('anime_journal_access_token',f.token);localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${f.user_id}`,'edit');window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},f)
  await page.waitForFunction(()=>!document.querySelector('option[value=mine]')?.disabled)
  await page.getByLabel('从哪里挑',{exact:true}).selectOption('mine');await btn('选片题材').click();await page.getByRole('option',{name:'不限题材',exact:true}).click();await page.getByLabel('作品形式',{exact:true}).selectOption('')
  await choose();assert.equal(await cards().count(),3);assert.ok((await names()).every(n=>n.includes('本人想看')))
  assert.equal(writes.length,0);const own=await names()
  // Expired/changed cohort remains explicit, with no implicit fallback.
  await page.route('**/api/quick-pick/mine/**',async route=>route.fulfill({status:409,json:{detail:'synthetic changed cohort'}}))
  await btn('重新选一轮').click();await btn('按当前条件重新选片').waitFor();assert.equal(await cards().count(),0)
  await page.unroute('**/api/quick-pick/mine/**');await btn('按当前条件重新选片').click();await cards().first().waitFor();assert.deepEqual(new Set(await names()),new Set(own))
  await page.getByLabel('从哪里挑',{exact:true}).selectOption('public');await choose()
  const want=page.getByRole('button',{name:/^将.+加入想看$/}).first();await want.waitFor();const wantedTitle=await want.locator('xpath=ancestor::article').locator('h3').textContent();await want.click()
  const wantedCard=cards().filter({has:page.getByRole('heading',{name:wantedTitle,exact:true})})
  await wantedCard.locator('.discovery-owned').waitFor();assert.equal(writes.filter(p=>/\/discovery\/\d+\/want\//.test(p)).length,1)
  await wantedCard.locator('summary').click();await wantedCard.getByRole('button',{name:/^安排.+观看计划$/}).click()
  const plan=page.getByRole('dialog',{name:'加入观看计划',exact:true});await plan.waitFor();await plan.getByRole('button',{name:'取消',exact:true}).click()
  assert.equal(writes.length,1)
  // Switch accounts in place; old private titles disappear before new results.
  await page.evaluate(token=>{localStorage.setItem('anime_journal_access_token',token);window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},f.other_token)
  await page.getByRole('heading',{name:'选好条件，再翻开三部作品',exact:true}).waitFor();assert.equal(await cards().count(),0)
  await page.evaluate(f=>{localStorage.setItem('anime_journal_access_token',f.token);window.dispatchEvent(new StorageEvent('storage',{key:'anime_journal_access_token'}))},f)
  await page.goto(base+'/dashboard');await page.getByRole('navigation',{name:'私人手账工作区'}).getByRole('button',{name:'观看计划',exact:true}).click();await btn('日历订阅').click()
  const dialog=page.getByRole('dialog',{name:'观看计划 · 日历订阅',exact:true});await dialog.getByText('1 条可同步',{exact:true}).waitFor()
  for(const name of ['全部当前计划','仅优先看']){const node=dialog.getByRole('button',{name,exact:true});await node.hover();assert.equal(await node.evaluate(el=>getComputedStyle(el).color),name==='全部当前计划'?'rgb(255, 255, 255)':'rgb(17, 17, 17)');assert.equal(await node.evaluate(el=>getComputedStyle(el).backgroundColor),name==='全部当前计划'?'rgb(17, 17, 17)':'rgb(234, 247, 242)')}
  await page.screenshot({path:'../.tools/quick-pick-e2-qa/calendar-hover.png'})
  assert.deepEqual(errors,[]);console.log('E2 browser checks passed: explicit three-work selection, no-repeat cycle, filter search and empty states, detail return, four widths, wishlist isolation, account switch, conflict recovery and calendar hover contrast.')
}finally{await browser.close()}
