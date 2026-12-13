import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5197',backend='http://127.0.0.1:8076'
const fixture=JSON.parse(await readFile('../.tools/airing-f2-fixture.json','utf8'))
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
const browser=await chromium.launch({channel:'msedge',headless:true}),errors=[]
const contexts=[]
await mkdir('../.tools/airing-f2-qa',{recursive:true})
const setup=async user=>{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});contexts.push(context)
  if(user)await context.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},user)
  await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===base&&url.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+url.pathname+url.search})});if(url.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art});return route.continue()})
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));return{context,page}
}
const api=async(context,path,user)=>{const r=await context.request.get(backend+'/api/'+path,{headers:user?{Authorization:`Bearer ${user.access}`}:{}});assert.equal(r.status(),200,await r.text());return r.json()}
const day=fixture.date,dateQuery=`date=${day}&span=day`,id=n=>1902800000+n
try{
  const{context,page}=await setup(),workspace=page.locator('.airing-workspace')
  await page.goto(`${base}/season?view=week&${dateQuery}`);await workspace.locator('.airing-row').first().waitFor()
  assert.equal(await workspace.locator('.airing-row').count(),24)
  const payload=await api(context,`airing/?${dateQuery}`);assert.equal(payload.count,32);assert.equal(payload.results[0].channels.length,2)
  await page.getByRole('button',{name:'频道与来源（2）',exact:true}).click();assert.ok((await workspace.innerText()).includes('AT-X'))
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:1000})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`public overflow ${width}`)
    await page.screenshot({path:`../.tools/airing-f2-qa/public-${width}.png`})
  }
  await page.setViewportSize({width:390,height:1000});await workspace.locator('.airing-filter-toggle').click();await page.getByRole('button',{name:'放送题材',exact:true}).click();await page.getByRole('searchbox').fill('日常');await page.getByRole('option',{name:'日常',exact:true}).click();await workspace.locator('.airing-row').first().waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.getByRole('button',{name:'放送题材',exact:true}).click();await page.getByRole('option',{name:'不限题材',exact:true}).click();await workspace.locator('.airing-row').first().waitFor()
  await page.getByRole('button',{name:'下一页日程',exact:true}).click();await workspace.locator('.airing-row').first().waitFor();await page.waitForFunction(()=>document.querySelectorAll('.airing-row').length===8)
  assert.ok((await workspace.innerText()).includes('来源已撤销'));assert.ok((await workspace.innerText()).includes('排程待核对'))
  const url=page.url();await workspace.locator('.airing-copy a').first().click();await page.locator('#show-airing').click();await page.getByRole('region',{name:'作品放送安排'}).waitFor();await page.locator('.work-airing ol').waitFor()
  await page.locator('.work-airing-next').waitFor()
  await page.getByRole('link',{name:'← 返回本季与放送',exact:true}).click();await workspace.locator('.airing-row').first().waitFor();assert.equal(page.url(),url)
  await page.getByLabel('日程时区',{exact:true}).selectOption('Asia/Tokyo');await workspace.locator('.airing-result-heading').waitFor();assert.equal(await page.getByLabel('日程时区',{exact:true}).inputValue(),'Asia/Tokyo')
  await page.goto(`${base}/season?view=week&${dateQuery}&mine=watching`);await page.getByRole('link',{name:'登录并返回 ↗',exact:true}).waitFor();assert.equal(await workspace.locator('.airing-row').count(),0)

  const owner=await setup(fixture.users.owner),p=owner.page,cal=p.locator('.airing-workspace')
  await p.goto(`${base}/dashboard?calendar=1&${dateQuery}`);await cal.locator('.airing-row').first().waitFor();assert.equal(await cal.locator('.airing-row').count(),3)
  const privateData=await api(owner.context,`airing/mine/?${dateQuery}`,fixture.users.owner)
  assert.equal(privateData.owner_id,fixture.users.owner.id);assert.ok(!JSON.stringify(privateData).includes('私人长评'));assert.ok(!JSON.stringify(privateData).includes('计划备注'))
  for(const width of [320,390,768,1440]){await p.setViewportSize({width,height:1000});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`private overflow ${width}`);await cal.screenshot({path:`../.tools/airing-f2-qa/private-${width}.png`})}
  await p.getByLabel('日历内容图层',{exact:true}).selectOption('plans');await p.waitForFunction(()=>document.querySelectorAll('.airing-row').length===1);assert.equal(await cal.locator('.airing-plan').count(),1)
  await p.getByLabel('日历内容图层',{exact:true}).selectOption('broadcast');await p.waitForFunction(()=>document.querySelectorAll('.airing-row').length===2)
  const ownURL=p.url();await cal.locator('.airing-copy a').first().click();await p.locator('#show-airing').click();await p.locator('.work-airing').waitFor();await p.getByRole('link',{name:'← 返回我的日历',exact:true}).click();await cal.locator('.airing-row').first().waitFor();assert.equal(p.url(),ownURL)
  await p.goto(`${base}/season?view=week&${dateQuery}&mine=watching`);await p.locator('.discovery-entry-trigger').first().waitFor();await p.getByRole('button',{name:'安排这天看',exact:true}).first().click();await p.getByRole('dialog').getByRole('button',{name:'核对手账并安排',exact:true}).click()
  const form=p.locator('.plan-form');await form.waitFor();assert.equal(await form.getByLabel('计划开始时间',{exact:true}).inputValue(),day)
  const record=fixture.records.owner1,before=await api(owner.context,`records/${record}/watch-plan/`,fixture.users.owner)
  assert.equal(before.plan.planned_for,day)
  const target=new Date(day+'T00:00:00Z');target.setUTCDate(target.getUTCDate()+1);const next=target.toISOString().slice(0,10)
  await form.getByLabel('计划开始时间',{exact:true}).fill(next);await form.getByRole('button',{name:'保存观看安排',exact:true}).click();await form.waitFor({state:'detached'})
  const after=await api(owner.context,`records/${record}/watch-plan/`,fixture.users.owner);assert.equal(after.plan.planned_for,next)
  const privateRecord=await api(owner.context,`records/${record}/`,fixture.users.owner);assert.equal(privateRecord.review,'F2 私人长评必须保留');assert.equal(privateRecord.personal_score,'9.3')
  const unchanged=await api(owner.context,`airing/${id(1)}/`);assert.equal(unchanged.results[0].start,fixture.future)
  await p.goto(`${base}/`);await p.locator('.home-airing').waitFor();await p.locator('.home-airing').getByRole('link',{name:'打开我的日历 ↗',exact:true}).waitFor()
  const other=await setup(fixture.users.other);const otherData=await api(other.context,`airing/mine/?${dateQuery}`,fixture.users.other);assert.equal(otherData.results.filter(r=>r.kind==='broadcast').length,1);assert.equal(otherData.results.find(r=>r.kind==='broadcast').item.bangumi_id,id(3))
  await page.emulateMedia({reducedMotion:'reduce'});await page.goto(`${base}/season?view=week&${dateQuery}`);await workspace.locator('.airing-row').first().waitFor()
  await page.route('**/api/airing/?*',async route=>{const response=await route.fetch({url:backend+'/api/airing/?'+new URL(route.request().url()).searchParams});const data=await response.json();data.source.status='stale';data.source.precise_ready=false;for(const row of data.results)if(['scheduled','elapsed'].includes(row.state))row.state='reference';return route.fulfill({json:data})})
  await page.getByRole('button',{name:'刷新日程',exact:true}).click();await workspace.locator('.airing-source.is-stale').waitFor();assert.ok((await workspace.innerText()).includes('上次排程参考'))
  assert.deepEqual(errors,[])
  console.log('F2 passed: dated public/private schedules, four widths, channels, uncertainty, account isolation, detail return, explicit plan draft/save, preserved journal, unchanged source, home entry and stale-reference UI.')
}finally{for(const c of contexts)await c.close();await browser.close()}
