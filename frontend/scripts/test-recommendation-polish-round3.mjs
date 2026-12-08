import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5194',out='../.tools/recommendation-polish-round3'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),errors=[]
try{
  const fixture=JSON.parse(await readFile('../.tools/workspace-e3-fixture.json','utf8'))
  const own=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  await own.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},fixture.users.owner)
  await own.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===base&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:'http://127.0.0.1:8075'+u.pathname+u.search})});return u.origin===base?route.continue():route.abort()})
  const p=await own.newPage();p.on('pageerror',e=>errors.push(e.message))
  for(const calendar of [false,true]){
    await p.goto(base+'/dashboard'+(calendar?'?calendar=1':''))
    if(!calendar)await p.getByRole('navigation',{name:'私人手账工作区'}).getByRole('button',{name:'观看计划',exact:true}).click()
    const add=p.getByRole('button',{name:'＋ 添加计划',exact:true});await add.waitFor();await add.click()
    const dialog=p.getByRole('dialog',{name:'从私人手账添加计划'});await dialog.getByText('E3 合成作品 01',{exact:true}).waitFor()
    assert.ok(await dialog.evaluate(el=>el.parentElement===document.body&&el.getBoundingClientRect().width>0))
    await p.screenshot({path:`${out}/plan-${calendar?'calendar':'list'}.png`})
    await p.keyboard.press('Escape');await dialog.waitFor({state:'detached'})
    assert.equal(await p.evaluate(()=>document.body.style.overflow),'');assert.ok(await add.evaluate(el=>el===document.activeElement))
    await add.click();await dialog.getByRole('button',{name:'安排此作品',exact:true}).first().click()
    await p.getByRole('button',{name:'加入观看计划',exact:true}).click();await p.locator('.plan-form').waitFor()
    assert.ok(p.url().includes(calendar?'calendar=1':'dashboard'))
  }
  await own.close()

  const ctx=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  await ctx.addInitScript(()=>{const original=window.setTimeout;window.setTimeout=(fn,ms,...args)=>original(fn,[80,130].includes(ms)?500:ms,...args)})
  await ctx.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000)
  await page.goto(base+'/tests/fixtures/creditsHarness.html');await page.getByRole('link',{name:'从推荐页开始'}).click();await page.getByRole('link',{name:/人物与制作/}).click()
  const outer=page.locator('.rec-dialog--credits');await outer.waitFor()
  assert.equal(await outer.locator(':scope>.rec-dialog-header').count(),0)
  assert.equal(await page.locator('.rec-chapter-label').count(),0)
  await page.getByLabel('声优姓名或人物链接').fill('合成');await page.getByRole('button',{name:/查找/}).last().click();await page.getByRole('button',{name:'查看关联作品'}).first().click()
  await page.locator('.credits-work-grid .rec-card-actions').first().waitFor()
  const actions=page.locator('.credits-work-grid .rec-card-actions').first()
  assert.ok((await actions.innerText()).includes('观看安排'));assert.ok((await actions.innerText()).includes('收录到片单'))
  await actions.getByRole('button',{name:/观看计划/}).click();await page.getByRole('dialog',{name:'加入观看计划',exact:true}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click()
  await actions.getByRole('button',{name:/详情/}).click();await page.locator('.rec-detail-skeleton').waitFor();await page.locator('.rec-detail-actions').waitFor()
  const toolbar=page.locator('.rec-detail-actions');assert.ok((await toolbar.innerText()).includes('收录到片单'));assert.ok((await toolbar.innerText()).includes('观看安排'))
  assert.match((await toolbar.locator('button').last().innerText()),/关闭详情/)
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});assert.ok(await page.locator('.rec-dialog').last().evaluate(el=>el.scrollWidth<=el.clientWidth+1));await page.screenshot({path:`${out}/credits-detail-${width}.png`})}
  await toolbar.getByRole('button',{name:'关闭详情',exact:true}).click()
  await page.getByRole('button',{name:'关闭人物与制作',exact:true}).click();await page.getByLabel('声优姓名或人物链接').waitFor()
  await page.goto(base+'/tests/fixtures/seriesHarness.html');await page.getByRole('link',{name:'直接打开系列页'}).click();await page.locator('.series-row .rec-card-actions').first().waitFor()
  assert.equal(await page.locator('.series-kicker').count(),0)
  assert.notEqual(await page.locator('.series-heading').evaluate(el=>getComputedStyle(el).backgroundImage),'none')
  await page.locator('.series-row .rec-card-actions').first().getByRole('button',{name:/详情/}).click();await page.locator('.rec-detail-skeleton').waitFor();await page.locator('.rec-detail-actions').waitFor()
  assert.ok((await page.locator('.rec-detail-actions').innerText()).includes('观看安排'))
  await page.screenshot({path:`${out}/series-detail.png`})
  assert.deepEqual(errors,[])
  console.log('Round3 passed: list/calendar picker visible, Escape/focus/body unlock, plan draft handoff; integrated credits header; cards and nested plan/detail actions; skeletons; series grid; four detail widths. Local synthetic data only.')
  await ctx.close()
}finally{await browser.close()}
