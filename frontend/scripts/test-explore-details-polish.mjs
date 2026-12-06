import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'

// Local E3 synthetic catalog only; the test opens controls but never writes a record.
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5196',backend='http://127.0.0.1:8075'
const fixture=JSON.parse(await readFile('../.tools/workspace-e3-fixture.json','utf8'))
const browser=await chromium.launch({channel:'msedge',headless:true})
const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
await context.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},fixture.users.owner)
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
await context.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===base&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+u.pathname+u.search})});if(u.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art});return route.continue()})
const page=await context.newPage(),errors=[],writes=[];page.setDefaultTimeout(20000)
page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(new URL(r.url()).origin===base&&r.method()==='POST')writes.push(new URL(r.url()).pathname)})
const out='../.tools/explore-details-qa';await mkdir(out,{recursive:true})
const style=el=>{const s=getComputedStyle(el);return {size:s.fontSize,weight:s.fontWeight,line:s.lineHeight,left:s.paddingLeft,right:s.paddingRight,top:s.paddingTop,bottom:s.paddingBottom,border:s.borderWidth}}
const overflow=async label=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label)
async function options(label){
  const trigger=page.getByRole('button',{name:label,exact:true});await trigger.click()
  const options=page.locator('.searchable-select__option');await options.first().waitFor()
  for(const option of await options.all()){
    const s=await option.evaluate(el=>{const s=getComputedStyle(el);return {border:s.borderWidth,line:s.textDecorationLine}})
    assert.equal(s.border,'0px',`${label} option border`);assert.equal(s.line,'none')
  }
  await page.getByRole('searchbox').fill('日常');assert.equal(await options.count(),1)
  await page.keyboard.press('Escape');assert.ok(await options.first().isHidden())
}
let menuStyle
async function menu(name,root=page){
  const control=root.locator('.discovery-action-menu').first();await control.locator('summary').click()
  const panel=control.locator(':scope>div'),buttons=panel.locator('button'),link=panel.getByRole('link',{name:'资料纠错',exact:true})
  await buttons.first().waitFor()
  const values=await buttons.evaluateAll(nodes=>nodes.map(el=>{const s=getComputedStyle(el);return {size:s.fontSize,weight:s.fontWeight,line:s.lineHeight,left:s.paddingLeft,right:s.paddingRight,top:s.paddingTop,bottom:s.paddingBottom,border:s.borderWidth}}))
  assert.equal(values[0].size,'14px');assert.equal(values[0].weight,'800');assert.deepEqual(values[1],values[0])
  const value={button:values[0],link:await link.evaluate(style)};assert.equal(value.link.weight,'400');assert.equal(value.link.left,value.button.left)
  if(menuStyle)assert.deepEqual(value,menuStyle,`${name} menu matches shared reference`);else menuStyle=value
  await page.screenshot({path:`${out}/menu-${name}.png`});await control.locator('summary').press('Escape')
}
async function status(root=page,owned=false){
  await root.locator('.discovery-entry-trigger').first().click()
  const pop=page.locator('.discovery-status-popover:popover-open');await pop.waitFor()
  const buttons=await pop.locator('button').evaluateAll(nodes=>nodes.map(el=>{const s=getComputedStyle(el);return {size:s.fontSize,weight:s.fontWeight,left:s.paddingLeft}}))
  assert.ok(buttons.every(s=>s.size==='14px'&&s.weight==='800'&&s.left==='12px'))
  if(owned)assert.equal((await pop.getByRole('link').evaluate(style)).left,buttons[0].left)
  await page.keyboard.press('Escape')
}
try{
  await page.goto(base+'/discover?q=1902700001');await page.locator('.discovery-entry-trigger.is-owned').waitFor()
  const nav=page.getByRole('navigation',{name:'动画探索入口'}),labels=await nav.getByRole('link').allTextContents()
  assert.deepEqual(labels,['动画目录','本季与放送','榜单与数据','帮我选番剧'])
  const navY=(await nav.boundingBox()).y
  const ranking=nav.getByRole('link',{name:'榜单与数据',exact:true}),pick=nav.getByRole('link',{name:'帮我选番剧',exact:true})
  const rb=await ranking.boundingBox(),pb=await pick.boundingBox();assert.ok(Math.abs(rb.y-pb.y)<1&&pb.x-rb.x-rb.width<14)
  const hover=async link=>{await link.hover();return link.evaluate(el=>{const s=getComputedStyle(el);return {bg:s.backgroundColor,shadow:s.boxShadow,transform:s.transform,color:s.color,padding:s.padding}})}
  assert.deepEqual(await hover(pick),await hover(ranking));assert.equal(await pick.locator('i,svg').count(),0)
  await status(page,true);await menu('catalog')
  await page.goto(base+'/pick');await page.getByRole('heading',{name:'帮我选番剧',exact:true}).waitFor()
  assert.ok(Math.abs((await page.locator('.public-explore-nav').boundingBox()).y-navY)<=1,'initial pick top matches catalog')
  await options('选片题材')
  assert.equal(await page.getByRole('button',{name:'帮我选三部',exact:true}).evaluate(el=>getComputedStyle(el).fontWeight),'800')
  await page.getByRole('button',{name:'帮我选三部',exact:true}).click();await page.locator('.pick-card').first().waitFor()
  assert.ok(await page.locator('#pick-result-title').evaluate(el=>document.activeElement===el&&el.getBoundingClientRect().top>=70&&el.getBoundingClientRect().top<=115),'result focused and visible below sticky header')
  const first=await page.locator('.pick-card h3').allTextContents();await menu('pick')
  await page.getByRole('button',{name:'换一组',exact:true}).click();await page.waitForFunction(old=>{const nodes=[...document.querySelectorAll('.pick-card h3')];return nodes.length===3&&JSON.stringify(nodes.map(el=>el.textContent))!==JSON.stringify(old)},first)
  const second=await page.locator('.pick-card h3').allTextContents()
  assert.ok(await page.locator('#pick-result-title').evaluate(el=>document.activeElement===el))
  await page.locator('.pick-cover').first().click();await page.getByRole('link',{name:'← 返回帮我选番剧',exact:true}).click();await page.locator('.pick-card').first().waitFor()
  assert.deepEqual(await page.locator('.pick-card h3').allTextContents(),second,'return preserves the selected batch')
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});await overflow(`pick ${width}`);await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await page.screenshot({path:`${out}/pick-${width}.png`})}
  await page.setViewportSize({width:1440,height:900})
  await page.goto(`${base}/season?year=${fixture.year}&quarter=${fixture.quarter}`);await page.locator('.discovery-entry-trigger').first().waitFor();await menu('season')
  await page.goto(base+'/season?view=week');await page.locator('.airing-filter-toggle').click();await options('放送题材')
  for(const view of ['merit','score','follow','data']){
    await page.goto(`${base}/rankings?view=${view}${view==='data'?'&data_mode=works':''}`);await page.locator('.discovery-entry-trigger').first().waitFor();await menu(view);await status()
  }
  await page.goto(base+'/rankings?view=data&data_mode=overview');await page.locator('.ranking-representatives .discovery-entry-trigger').first().waitFor();await status(page.locator('.ranking-representatives'))
  await page.goto(base+'/discover/1902700001');await page.locator('.discovery-continue').waitFor()
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});await overflow(`detail ${width}`)
    assert.equal(await page.locator('.discovery-detail-end').evaluate(el=>getComputedStyle(el).borderTopWidth),'0px')
    for(const link of await page.locator('.discovery-continue a').all())assert.ok(await link.evaluate(el=>{const s=getComputedStyle(el);return parseFloat(s.paddingBottom)<=2&&parseFloat(s.minHeight)===0}))
  }
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
  console.log('Explore polish passed: adjacent four-tab nav, hover parity, stable initial spacing, result focus/scroll/return, borderless searchable options, shared menus across six views and overview status weights, compact detail links; four widths; no writes.')
}finally{await context.close();await browser.close()}
