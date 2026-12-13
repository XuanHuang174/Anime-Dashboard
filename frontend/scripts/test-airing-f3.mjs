import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright')
const ICAL=(await import(pathToFileURL(require.resolve(process.env.ICAL_MODULE||'ical.js')).href)).default
const base='http://127.0.0.1:5197',backend='http://127.0.0.1:8076'
const fixture=JSON.parse(await readFile('../.tools/airing-f2-fixture.json','utf8'))
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
const browser=await chromium.launch({channel:'msedge',headless:true}),contexts=[],errors=[]
await mkdir('../.tools/airing-f3-qa',{recursive:true})
async function setup(user){
  const context=await browser.newContext({viewport:{width:1440,height:1000}});contexts.push(context)
  if(user)await context.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},user)
  await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===base&&url.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})});if(url.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art});return route.continue()})
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));return{context,page}
}
const component=text=>new ICAL.Component(ICAL.parse(text)),events=text=>component(text).getAllSubcomponents('vevent')
try{
  const guest=await setup();await guest.page.goto(base+'/season?view=week');await guest.page.getByRole('link',{name:'登录订阅新集放送 ↗'}).waitFor()
  const {page,context}=await setup(fixture.users.owner)
  const request=async path=>context.request.get(backend+path)
  await page.goto(base+'/season?view=week');await page.getByRole('button',{name:'放送日历订阅',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'新集放送 · 日历订阅'})
  await dialog.getByText('尚未开启',{exact:true}).waitFor();assert.ok((await dialog.innerText()).includes('2 集可同步'))
  await dialog.getByLabel('放送日历提醒',{exact:true}).selectOption('15');await dialog.getByText('2 集可同步',{exact:true}).waitFor()
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:1000})
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),`dialog overflow ${width}`)
    await page.screenshot({path:`../.tools/airing-f3-qa/dialog-${width}.png`})
  }
  await dialog.getByRole('checkbox',{name:'我了解链接的访问范围，并确认所选范围与提醒'}).check()
  await dialog.getByRole('button',{name:'开启放送订阅并生成链接',exact:true}).click()
  const link=dialog.getByLabel('本次生成的放送订阅链接',{exact:true});await link.waitFor()
  const path=new URL(await link.inputValue()).pathname
  const response=await request(path);assert.equal(response.status(),200)
  const first=await response.text(),firstEvents=events(first)
  assert.equal(firstEvents.length,2);assert.ok(firstEvents.every(e=>e.getAllSubcomponents('valarm').length===1))
  assert.equal(firstEvents[0].getFirstPropertyValue('dtstart').isDate,false)
  assert.equal(firstEvents[0].getFirstPropertyValue('dtstart').toJSDate().toISOString(),new Date(fixture.future).toISOString())
  assert.ok(!first.includes('私人长评')&&!first.includes('计划备注'))
  assert.ok(firstEvents[0].getFirstSubcomponent('valarm').getFirstPropertyValue('trigger').toSeconds()===-900)
  const downloadPromise=page.waitForEvent('download');await dialog.getByRole('button',{name:'下载分集 .ics 快照',exact:true}).click()
  const download=await downloadPromise;const downloadPath='../.tools/airing-f3-qa/episode-snapshot.ics';await download.saveAs(downloadPath)
  assert.equal(events(await readFile(downloadPath,'utf8')).length,2)
  await dialog.getByRole('button',{name:'关闭放送订阅',exact:true}).click();await page.getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialog.getByText('订阅中',{exact:true}).waitFor();assert.equal(await link.count(),0)
  let lost=true
  await context.route('**/api/airing/calendar/',async route=>{
    const req=route.request();if(lost&&req.method()==='POST'&&req.postDataJSON().action==='pause'){
      lost=false;await route.fetch({url:backend+'/api/airing/calendar/'});return route.abort('failed')
    }
    return route.fallback()
  })
  await dialog.getByRole('button',{name:'暂停放送订阅',exact:true}).click();await dialog.getByRole('button',{name:'使用原操作重试',exact:true}).click()
  await dialog.getByText('已暂停',{exact:true}).waitFor()
  const paused=events(await (await request(path)).text());assert.ok(paused.every(e=>e.getFirstPropertyValue('status')==='CANCELLED'&&!e.getFirstSubcomponent('valarm')))
  assert.deepEqual(paused.map(e=>e.getFirstPropertyValue('uid')),firstEvents.map(e=>e.getFirstPropertyValue('uid')))
  await dialog.getByRole('button',{name:'恢复放送订阅',exact:true}).click();await dialog.getByText('订阅中',{exact:true}).waitFor()
  const resumed=events(await (await request(path)).text());assert.ok(resumed.every(e=>e.getFirstPropertyValue('sequence')>paused[0].getFirstPropertyValue('sequence')))
  await dialog.getByLabel('放送订阅范围',{exact:true}).selectOption('selected');await dialog.getByLabel('搜索订阅作品',{exact:true}).fill('01')
  await dialog.getByRole('checkbox',{name:'F2 合成作品 01',exact:true}).click();await dialog.getByText('1 集可同步',{exact:true}).waitFor();assert.equal(await dialog.getByRole('checkbox',{name:'F2 合成作品 01',exact:true}).isChecked(),true)
  await dialog.getByRole('checkbox',{name:'我了解链接的访问范围，并确认所选范围与提醒'}).check();await dialog.getByRole('button',{name:'保存订阅范围与提醒',exact:true}).click();await dialog.getByRole('button',{name:'保存订阅范围与提醒',exact:true}).waitFor({state:'detached'})
  const narrowed=events(await (await request(path)).text());assert.equal(narrowed.filter(e=>e.getFirstPropertyValue('status')==='CONFIRMED').length,1);assert.equal(narrowed.filter(e=>e.getFirstPropertyValue('status')==='CANCELLED').length,1)
  await dialog.getByRole('button',{name:'重新生成放送链接',exact:true}).click();await dialog.getByRole('button',{name:'确认重新生成',exact:true}).click();await link.waitFor()
  const newPath=new URL(await link.inputValue()).pathname;assert.notEqual(path,newPath);assert.equal((await request(path)).status(),404)
  await dialog.getByRole('button',{name:'撤销放送订阅',exact:true}).click();await dialog.getByRole('button',{name:'确认撤销',exact:true}).click();await dialog.getByText('已撤销',{exact:true}).waitFor();assert.equal((await request(newPath)).status(),404)
  await dialog.getByRole('button',{name:'关闭放送订阅',exact:true}).click()
  await page.goto(base+'/discover/1902800001');await page.locator('#show-airing').click();await page.locator('.work-airing').getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialog.getByLabel('搜索订阅作品',{exact:true}).waitFor();assert.equal(await dialog.getByRole('checkbox',{name:'F2 合成作品 01',exact:true}).isChecked(),true);await dialog.getByRole('button',{name:'关闭放送订阅',exact:true}).click()
  const other=await setup(fixture.users.other);await other.page.goto(base+'/season?view=week');await other.page.getByRole('button',{name:'放送日历订阅',exact:true}).click();const otherDialog=other.page.getByRole('dialog');await otherDialog.getByText('尚未开启',{exact:true}).waitFor();assert.ok((await otherDialog.innerText()).includes('1 集可同步'));assert.equal(await otherDialog.getByLabel('本次生成的放送订阅链接',{exact:true}).count(),0)
  await otherDialog.getByRole('button',{name:'关闭放送订阅',exact:true}).click()
  await page.goto(base+'/dashboard?calendar=1');await page.getByRole('button',{name:'预览模式',exact:false}).click();await page.locator('.plan-calendar-subscriptions').getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialog.getByText('当前为只读预览，进入手账编辑模式后可管理放送订阅。',{exact:true}).waitFor();assert.equal(await dialog.getByRole('button',{name:'开启放送订阅并生成链接',exact:true}).count(),0)
  assert.deepEqual(errors,[])
  console.log('F3 passed: actual opt-in/download, independent ICS parser, four widths, original-operation retry, pause/resume, selection, stable UID/sequence, rotate/revoke, detail entry, owner isolation and read-only private view.')
}finally{await Promise.all(contexts.map(c=>c.close()));await browser.close()}
