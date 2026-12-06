import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'

// Uses only the isolated F2 SQLite fixture and local servers. No production writes.
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5197',backend='http://127.0.0.1:8076'
const fixture=JSON.parse(await readFile('../.tools/airing-f2-fixture.json','utf8'))
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
const browser=await chromium.launch({channel:'msedge',headless:true}),contexts=[],errors=[]
const out='../.tools/airing-polish-qa'
await mkdir(out,{recursive:true})
async function setup(user){
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});contexts.push(context)
  if(user)await context.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},user)
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin===base&&url.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})})
    if(url.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art})
    return route.continue()
  })
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));return{context,page}
}
const overflow=async(page,label)=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label)
async function selectedHover(button){
  await button.hover()
  const style=await button.evaluate(el=>{const s=getComputedStyle(el);return {bg:s.backgroundColor,color:s.color}})
  assert.equal(style.bg,'rgb(17, 17, 17)');assert.equal(style.color,'rgb(255, 253, 249)')
}
async function disclosure(trigger){
  await trigger.hover()
  const state=await trigger.evaluate(el=>({bg:getComputedStyle(el).backgroundColor,line:getComputedStyle(el).textDecorationLine,icon:getComputedStyle(el.querySelector('.disclosure-marker')).textDecorationLine,label:getComputedStyle(el.querySelector('.disclosure-label')).textDecorationLine,cursor:getComputedStyle(el).cursor}))
  assert.equal(state.bg,'rgba(0, 0, 0, 0)');assert.equal(state.line,'none');assert.equal(state.icon,'none');assert.equal(state.label,'underline');assert.equal(state.cursor,'pointer')
}
async function calendarChrome(page){
  const cal=page.locator('.airing-workspace')
  await cal.locator('.airing-row').first().waitFor()
  const dimensions=await cal.locator('.airing-toolbar').evaluate(el=>[...el.querySelectorAll('button,input,select')].filter(x=>x.getClientRects().length).map(x=>({label:x.getAttribute('aria-label')||x.textContent,height:x.getBoundingClientRect().height,bottom:x.getBoundingClientRect().bottom})))
  for(const d of dimensions)assert.equal(d.height,44,JSON.stringify(d))
  const date=dimensions.filter(d=>['上一段日程','日程日期','下一段日程','回到今天'].includes(d.label))
  assert.ok(Math.max(...date.map(d=>d.bottom))-Math.min(...date.map(d=>d.bottom))<=1,'date group bottoms align')
  await selectedHover(cal.getByRole('button',{name:'按周',exact:true}))
  const trigger=cal.getByRole('button',{name:'来源与时间口径',exact:true})
  await disclosure(trigger)
  const before=await trigger.boundingBox();await trigger.click();const after=await trigger.boundingBox()
  assert.ok(Math.abs(before.x-after.x)<=1&&Math.abs(before.y-after.y)<=1,'source trigger stays in place')
  await trigger.click()
  await trigger.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');assert.equal(await trigger.evaluate(el=>getComputedStyle(el).outlineStyle),'solid')
  await trigger.press('Enter');assert.equal(await trigger.getAttribute('aria-expanded'),'true');await trigger.press('Enter')
  const channels=cal.getByRole('button',{name:'频道与来源（2）',exact:true}).first()
  await disclosure(channels)
  await channels.click();assert.ok(await cal.getByText('AT-X',{exact:false}).first().isVisible());await channels.click()
}
async function dialogChecks(page,label){
  const dialog=page.getByRole('dialog',{name:'新集放送 · 日历订阅'})
  await dialog.locator('.calendar-consent').waitFor()
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:900})
    await dialog.locator('.calendar-consent').scrollIntoViewIfNeeded()
    const geometry=await dialog.locator('.calendar-consent').evaluate(el=>{
      const box=el.querySelector('input').getBoundingClientRect(),text=el.querySelector('span').getBoundingClientRect()
      return {width:box.width,height:box.height,dx:text.left-box.right,dy:text.top-box.top,direction:getComputedStyle(el).flexDirection}
    })
    assert.equal(geometry.direction,'row');assert.equal(geometry.width,20);assert.equal(geometry.height,20);assert.ok(geometry.dx>=8&&Math.abs(geometry.dy)<=5,JSON.stringify(geometry))
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),`dialog overflow ${label} ${width}`)
    const sections=await dialog.evaluate(el=>{
      const body=el.querySelector('.curation-dialog-body').getBoundingClientRect(),header=el.querySelector('header').getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect()
      return body.top>=header.bottom-1&&body.bottom<=footer.top+1&&el.scrollHeight<=el.clientHeight+1
    });assert.ok(sections,'only the body scrolls')
    await page.screenshot({path:`${out}/dialog-${label}-${width}.png`})
  }
  const consent=dialog.getByRole('checkbox',{name:'我了解链接的访问范围，并确认所选范围与提醒'})
  await dialog.locator('.calendar-consent>span').click();assert.ok(await consent.isChecked());await consent.uncheck()
  await disclosure(dialog.locator('.calendar-help summary'))
  await dialog.locator('.calendar-help summary').focus();await dialog.locator('.calendar-help summary').press('Enter')
  assert.ok(await dialog.locator('.calendar-help').evaluate(el=>el.open),'native help supports keyboard activation')
  await dialog.getByRole('button',{name:'关闭放送订阅',exact:true}).click()
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'放送日历订阅','focus returns to the opener')
}
try{
  const {page}=await setup(fixture.users.owner)
  const url=`${base}/season?view=week&date=${fixture.date}&span=week`
  await page.goto(url);await calendarChrome(page)
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}))
  assert.ok((await page.locator('.airing-row').nth(1).boundingBox()).y+(await page.locator('.airing-row').nth(1).boundingBox()).height<=900,'two complete schedule rows fit in the desktop first screen')
  await page.screenshot({path:`${out}/public-desktop.png`,fullPage:true})
  const cal=page.locator('.airing-workspace'),scope=page.getByLabel('日程观看范围',{exact:true}),before=await scope.boundingBox()
  await cal.locator('.airing-filter-toggle').click()
  const after=await scope.boundingBox();assert.deepEqual(after,before,'advanced filters do not relocate scope')
  const toggle=await cal.locator('.airing-filter-toggle').boundingBox();assert.ok(Math.abs(toggle.y-before.y)<=1,'filter buttons align with controls')
  await page.getByRole('button',{name:'放送题材',exact:true}).click()
  assert.equal(await page.getByRole('button',{name:'放送题材',exact:true}).evaluate(el=>getComputedStyle(el).borderRadius),'0px')
  await page.getByRole('searchbox').fill('日常');await page.getByRole('option',{name:'日常',exact:true}).click()
  await cal.locator('.airing-row').first().waitFor();await cal.locator('.airing-filter-toggle').click()
  assert.ok(await cal.locator('.airing-selected-filters').isVisible());assert.ok(await page.getByRole('button',{name:'放送题材',exact:true}).isHidden())
  await cal.getByRole('button',{name:'清除筛选',exact:true}).click();await cal.locator('.airing-row').first().waitFor()
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:900});await overflow(page,`public ${width}`)
    await page.screenshot({path:`${out}/public-${width}.png`})
  }
  await page.setViewportSize({width:1440,height:900})
  await page.getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialogChecks(page,'public')
  await page.goto(`${base}/discover/1902800001`);await page.locator('.work-airing-next').waitFor()
  const synopsis=page.locator('.discovery-synopsis>p').first()
  await page.getByRole('button',{name:'展开简介 ＋',exact:true}).waitFor()
  const collapsed=await synopsis.boundingBox();await page.getByRole('button',{name:'展开简介 ＋',exact:true}).click()
  assert.ok((await synopsis.boundingBox()).height>collapsed.height,'expanding reveals the full synopsis')
  await page.getByRole('button',{name:'收起简介 −',exact:true}).click()
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:900});await overflow(page,`detail ${width}`)
    const layout=await page.locator('.discovery-detail-body').evaluate(el=>[...el.children].map(c=>{const b=c.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width}}))
    if(width>1000)assert.ok(Math.abs(layout[0].y-layout[1].y)<1&&layout[1].x>layout[0].x,'desktop detail columns')
    else assert.ok(layout[1].y>layout[0].y&&Math.abs(layout[1].x-layout[0].x)<1,'mobile detail stacks')
    assert.equal(await page.locator('.work-airing [data-episode-key]').evaluateAll(rows=>new Set(rows.map(r=>r.dataset.episodeKey)).size),await page.locator('.work-airing [data-episode-key]').count(),'next episode appears once')
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}))
    await page.screenshot({path:`${out}/detail-${width}.png`,fullPage:true})
  }
  await page.getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialogChecks(page,'detail')
  await page.goto(`${base}/dashboard?calendar=1&date=${fixture.date}&span=week`);await calendarChrome(page)
  await selectedHover(page.getByRole('button',{name:'我的日历',exact:true}))
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:900});await overflow(page,`private ${width}`)
    await page.screenshot({path:`${out}/private-${width}.png`,fullPage:true})
  }
  await page.getByRole('button',{name:'放送日历订阅',exact:true}).click();await dialogChecks(page,'private')
  await page.getByRole('button',{name:'计划日历订阅',exact:true}).click()
  const plan=page.getByRole('dialog');await plan.locator('.calendar-consent').waitFor()
  assert.equal(await plan.locator('.calendar-consent').evaluate(el=>getComputedStyle(el).flexDirection),'row')
  await plan.getByRole('button',{name:'仅优先看',exact:true}).click();await plan.getByRole('button',{name:'仅优先看',exact:true}).hover()
  assert.equal(await plan.getByRole('button',{name:'仅优先看',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(17, 17, 17)')
  await plan.getByRole('button',{name:'关闭日历订阅',exact:true}).click()

  // Exercise display-only edge cases without changing the source or journal fixture.
  const edge=await setup()
  let mode='stale'
  await edge.context.route('**/api/airing/?*',async route=>{
    if(mode==='error')return route.fulfill({status:503,json:{detail:'日程暂未读取，请重试。'}})
    const response=await route.fetch({url:backend+'/api/airing/?'+new URL(route.request().url()).searchParams}),data=await response.json()
    data.source.status=mode;data.source.precise_ready=false
    if(mode==='missing'){data.results=[];data.count=0;data.pages=1;data.page=1}
    else for(const row of data.results){if(['scheduled','elapsed'].includes(row.state))row.state='reference';row.item.title='跨日放送与多频道的长标题测试'.repeat(8);row.channels=Array.from({length:12},(_,i)=>({...row.channels[0],name:`特别频道 ${i+1}`}))}
    return route.fulfill({json:data})
  })
  await edge.page.goto(url);await edge.page.locator('.airing-source.is-stale').waitFor()
  await edge.page.setViewportSize({width:320,height:900});await overflow(edge.page,'stale with long titles')
  await edge.page.getByRole('button',{name:'频道与来源（12）',exact:true}).first().click();await overflow(edge.page,'expanded many channels')
  await edge.page.screenshot({path:`${out}/edge-long-channels-320.png`})
  mode='missing';await edge.page.reload();await edge.page.locator('.airing-source.is-missing').waitFor();await edge.page.locator('.airing-empty').waitFor();await overflow(edge.page,'missing source')
  mode='error';await edge.page.reload();await edge.page.getByRole('alert').filter({hasText:'日程暂未读取'}).waitFor()
  mode='stale';await edge.page.getByRole('button',{name:'重新读取日程',exact:true}).click();await edge.page.locator('.airing-source.is-stale').waitFor()
  assert.deepEqual(errors,[])
  console.log('Airing polish: five widths, detail columns/deduplication, toolbar alignment, selected hover, disclosures and subscription dialogs from all three entries passed.')
}finally{await Promise.all(contexts.map(c=>c.close()));await browser.close()}
