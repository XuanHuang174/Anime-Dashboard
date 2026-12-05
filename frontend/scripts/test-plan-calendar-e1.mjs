import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base='http://127.0.0.1:5194', backend='http://127.0.0.1:8073'
const fixture=JSON.parse(await readFile('../.tools/calendar-e1-fixture.json','utf8'))
assert.match(fixture.username,/^calendar-e1-/)
const browser=await chromium.launch({channel:'msedge',headless:true})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
await context.addInitScript(({token,user_id})=>{localStorage.setItem('anime_journal_access_token',token);localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${user_id}`,'edit')},fixture)
const page=await context.newPage();page.setDefaultTimeout(15000)
await page.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.origin===base && (url.pathname.startsWith('/api/')||url.pathname.startsWith('/media/')))return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
  return route.continue()
})
const errors=[];page.on('pageerror',e=>errors.push(e.message))
const headers={Authorization:`Bearer ${fixture.token}`}
const get=async path=>{const r=await context.request.get(backend+'/api/'+path,{headers});assert.equal(r.status(),200);return r.json()}
const dialog=()=>page.getByRole('dialog',{name:'观看计划 · 日历订阅',exact:true})
const button=name=>dialog().getByRole('button',{name,exact:true})
const open=async()=>{await page.getByRole('region',{name:'观看计划工作区',exact:true}).getByRole('button',{name:'日历订阅',exact:true}).click();await dialog().getByText('2 条可同步',{exact:true}).waitFor()}
const link=()=>dialog().getByLabel('本次生成的专属订阅链接',{exact:true})
const feed=async url=>{const parsed=new URL(url);const r=await context.request.get(backend+parsed.pathname);return {status:r.status(),text:await r.text()}}
await mkdir('../.tools/calendar-e1-qa',{recursive:true})
try {
  await page.goto(base+'/dashboard')
  await page.getByRole('navigation',{name:'私人手账工作区'}).getByRole('button',{name:'观看计划',exact:true}).click()
  const before=await get(`records/${fixture.records[0]}/`)
  await open();assert.equal((await get('watch-plans/calendar/')).subscription.state,'none')
  assert.equal(await button('开启订阅并生成链接').isDisabled(),true)
  await dialog().getByText('待补日期 · 3 条',{exact:true}).click()
  assert.equal(await button('管理安排').count(),3)
  for(const [width,height] of [[320,568],[390,740],[768,900],[1440,1000]]){
    await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:width===390?'reduce':'no-preference'})
    assert.equal(await dialog().evaluate(el=>el.scrollWidth<=el.clientWidth),true)
    assert.equal(await dialog().evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight}),true)
    await page.screenshot({path:`../.tools/calendar-e1-qa/preview-${width}.png`})
  }
  await page.setViewportSize({width:1440,height:1000})
  const download=page.waitForEvent('download');await button('下载一次性 .ics 文件').click();assert.equal((await download).suggestedFilename(),'my-watch-plans.ics')
  assert.equal((await get('watch-plans/calendar/')).subscription.state,'none')
  await dialog().getByRole('checkbox').check();await button('开启订阅并生成链接').click();await link().waitFor()
  const original=await link().inputValue();const first=await feed(original)
  assert.equal(first.status,200);assert.equal(first.text.match(/BEGIN:VEVENT/g).length,2);assert.match(first.text,/DTSTART;VALUE=DATE:20300203/);assert.doesNotMatch(first.text,/私人长评|备注/)
  await button('暂停订阅').click();await button('恢复订阅').waitFor();assert.match((await feed(original)).text,/STATUS:CANCELLED/)
  await button('恢复订阅').click();await button('暂停订阅').waitFor();assert.match((await feed(original)).text,/STATUS:CONFIRMED/)
  await button('仅优先看').click();await dialog().getByText('1 条可同步',{exact:true}).waitFor();assert.equal((await get('watch-plans/calendar/')).subscription.scope,'active')
  await button('将订阅改为仅优先看').click();await dialog().getByText('当前订阅：仅优先看',{exact:true}).waitFor()
  let lost=false;const bodies=[]
  await page.route('**/api/watch-plans/calendar/',async route=>{
    if(route.request().method()!=='POST')return route.fallback()
    const body=route.request().postDataJSON();if(body.action!=='rotate')return route.fallback()
    bodies.push(body)
    if(!lost){lost=true;const response=await route.fetch({url:backend+'/api/watch-plans/calendar/'});assert.equal(response.status(),200);return route.fulfill({status:500,contentType:'application/json',body:'{}'})}
    return route.fallback()
  })
  await button('重新生成链接').click();await button('确认重新生成').click();await button('使用原操作重试').waitFor();await button('使用原操作重试').click()
  await dialog().getByText(/设置已保存。专属链接仅/).waitFor();assert.deepEqual(bodies[0],bodies[1]);assert.equal((await feed(original)).status,404)
  await button('重新生成链接').click();await button('确认重新生成').click();await link().waitFor();const rotated=await link().inputValue();assert.equal((await feed(rotated)).status,200)
  await button('关闭日历订阅').click();await page.getByRole('region',{name:'观看计划工作区',exact:true}).getByRole('button',{name:'日历订阅',exact:true}).click();await dialog().getByText('订阅中',{exact:true}).waitFor();assert.equal(await link().count(),0)
  await button('撤销订阅').click();await button('确认撤销订阅').click();await dialog().getByText('已撤销',{exact:true}).waitFor();assert.equal((await feed(rotated)).status,404)
  assert.deepEqual(await get(`records/${fixture.records[0]}/`),before)
  await button('关闭日历订阅').click()
  await page.getByRole('button',{name:'预览模式',exact:false}).click();await open();assert.equal(await button('开启订阅并生成链接').count(),0);await button('进入编辑管理').waitFor();await button('关闭日历订阅').click()
  // A bounded public-only selection fixture exposes the existing HomeSelection
  // component in this otherwise private, synthetic database. Private APIs above
  // use the real backend throughout.
  await page.route('**/api/home/selection/',route=>route.fulfill({json:{selection:{kind:'theme',title:'样式验收选页',reason:'公开合成资料',href:'/showcase',records:[{id:1,title:'合成选页',href:'/showcase',cover:'',tags:[]}]}}}))
  await page.goto(base+'/');await page.locator('.public-home-feature').waitFor();await page.waitForFunction(()=>document.querySelector('.public-home-page')?.dataset.homeLoading!=='true');await page.emulateMedia({reducedMotion:'reduce'});await page.locator('.public-home-feature').scrollIntoViewIfNeeded();await page.waitForTimeout(500);await page.locator('.public-home-feature').hover();await page.waitForTimeout(250)
  assert.match(await page.locator('.public-home-feature').evaluate(el=>getComputedStyle(el).boxShadow),/rgb\(255, 143, 171\)/)
  await page.locator('.public-home-pick-books>a').first().hover();await page.waitForTimeout(250);assert.equal(await page.locator('.public-home-pick-books>a').first().evaluate(el=>getComputedStyle(el).boxShadow),'none')
  assert.deepEqual(errors,[])
  console.log('E1 browser checks passed: private preview, consent, export, feed, pause/resume, scope, lost response, rotation, revoke, readonly, four widths and homepage hover styles.')
} finally {await browser.close()}
