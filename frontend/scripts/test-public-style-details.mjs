import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const origin=process.env.WORKSPACE_ORIGIN||'http://127.0.0.1:5194',live=!!process.env.WORKSPACE_ORIGIN
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:process.env.WORKSPACE_MOTION||'no-preference'})
const checks=[],errors=[],writes=[],out=new URL('../../.tools/public-style-details/',import.meta.url)
await mkdir(out,{recursive:true})
await context.route('**/*',async route=>{
 const r=route.request(),u=new URL(r.url())
 if(!['GET','HEAD','OPTIONS'].includes(r.method())){if(u.pathname.startsWith('/api/'))writes.push(u.pathname);return route.abort()}
 if(!live&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:'http://127.0.0.1:8073'+u.pathname+u.search})})
 if(!live&&u.hostname==='media.example.test')return route.fulfill({status:404,contentType:'text/plain',body:'synthetic missing image'})
 return route.continue()
})
const page=await context.newPage();page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(e.message))
const noOverflow=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)
const position=async node=>{const b=await node.boundingBox();return {x:b.x,y:b.y+await page.evaluate(()=>scrollY)}}
const ready=async()=>{await page.locator('main .workspace-loading').waitFor({state:'hidden'});await page.locator('main .workspace-disclosure-trigger').first().waitFor();await page.evaluate(()=>document.fonts.ready)}
try{
 for(const [path,labels] of [['/discover',['来源与规则']],[live?'/season':'/season?year=2025&quarter=4',['来源说明']],['/rankings?view=data',['来源与规则','覆盖详情']]]){
  await page.goto(origin+path);await ready()
  for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:1000})
   for(const label of labels){
    const trigger=page.getByRole('button',{name:label,exact:true});await trigger.scrollIntoViewIfNeeded();const before=await position(trigger)
    await trigger.click();const after=await position(trigger);assert(Math.abs(before.x-after.x)<1&&Math.abs(before.y-after.y)<1,`fixed trigger ${label} ${width} ${JSON.stringify({before,after})}`)
    await trigger.hover();assert.equal(await trigger.evaluate(n=>getComputedStyle(n).boxShadow),'none')
    assert(await noOverflow());await trigger.click();checks.push(`fixed-explanation-${path}-${label}-${width}`)
   }
  }
 }
 for(const [path,label] of [['/discover','全部题材'],[live?'/season':'/season?year=2025&quarter=4','题材'],['/rankings','题材']]){
  await page.goto(origin+path);await ready()
  if(path==='/discover')await page.getByRole('button',{name:/更多筛选/}).click()
  for(const width of [1440,320]){
   await page.setViewportSize({width,height:1000});const trigger=page.getByRole('button',{name:label,exact:true});await trigger.click()
   const panel=page.locator('.searchable-select__panel'),box=await panel.boundingBox();assert(box.height<=282&&box.x>=0&&box.x+box.width<=width+1,'bounded dropdown')
   const url=page.url();await page.getByRole('searchbox',{name:'搜索题材',exact:true}).fill('不存在的题材')
   await page.getByText('没有匹配选项',{exact:true}).waitFor();assert.equal(page.url(),url)
   await page.keyboard.press('Escape');assert.equal(await trigger.getAttribute('aria-expanded'),'false');assert(await trigger.evaluate(n=>document.activeElement===n))
   await trigger.click();await page.getByRole('searchbox',{name:'搜索题材',exact:true}).fill('日常');await page.keyboard.press('Enter')
   if(path==='/discover'){
    assert.equal(page.url(),url)
    await page.getByRole('button',{name:/应用筛选/}).click()
    await page.waitForURL(u=>u.searchParams.get('tag')==='日常')
    await page.getByRole('button',{name:/更多筛选/}).click()
   }
   await ready()
   assert.equal(new URL(page.url()).searchParams.get('tag'),'日常');assert.equal(await trigger.innerText().then(s=>s.trim()),'日常');assert(await noOverflow());checks.push(`searchable-topic-${path}-${width}`)
  }
 }
 await page.goto(origin+'/discover');await ready();await page.setViewportSize({width:1440,height:1000})
 const active=page.getByRole('button',{name:'全部',exact:true});assert.equal(await active.evaluate(n=>getComputedStyle(n).borderTopWidth),'3px');assert.equal(await active.evaluate(n=>getComputedStyle(n).borderBottomWidth),'0px')
 const card=page.locator('.discovery-card').first();await card.hover();assert.equal(await card.evaluate(n=>getComputedStyle(n).boxShadow),'none')
 await card.locator('a').first().focus();assert.equal(await card.evaluate(n=>getComputedStyle(n).outlineStyle),'none');checks.push('card-focus-hover-and-three-sided-tab')
 await page.goto(origin+'/rankings?view=data');await ready();await page.getByRole('button',{name:'覆盖详情',exact:true}).click();await page.getByRole('button',{name:'来源与规则',exact:true}).click()
 await page.locator('.ranking-mini-row a').first().click();await page.locator('.discovery-detail-hero').waitFor();await page.getByRole('link',{name:'← 返回榜单与数据',exact:true}).click();await ready()
 assert.equal(await page.getByRole('button',{name:'覆盖详情',exact:true}).getAttribute('aria-expanded'),'true');assert.equal(await page.getByRole('button',{name:'来源与规则',exact:true}).getAttribute('aria-expanded'),'true');checks.push('expanded-source-coverage-survive-detail-return')
 await page.goto(origin+'/');await page.locator('.public-home-feature').waitFor()
 assert.equal(await page.locator('.public-home-intro,.public-home-side-label,.public-home-art-caption,.public-home-ribbon').count(),0)
 await page.locator('.public-home-feature').scrollIntoViewIfNeeded();await page.waitForFunction(()=>document.querySelector('[aria-labelledby=home-records-title]')?.dataset.homeLoading==='false')
 await page.locator('.public-home-feature').hover();await page.waitForTimeout(250);const featureShadow=await page.locator('.public-home-feature').evaluate(n=>getComputedStyle(n).boxShadow);assert(featureShadow.includes('17, 17, 17'),featureShadow)
 for(const link of await page.locator('.public-home-public-links>a').all()){await link.hover();await page.waitForTimeout(250);assert((await link.evaluate(n=>getComputedStyle(n).boxShadow)).includes('17, 17, 17'))}
 for(const link of await page.locator('.public-home-season:not(.public-home-rankings) a').all()){await link.hover();await page.waitForTimeout(250);assert((await link.evaluate(n=>getComputedStyle(n).boxShadow)).includes('255, 255, 255'))}
 checks.push('homepage-adornments-and-targeted-shadows')
 for(const path of ['/featured','/universe']){
  await page.goto(origin+path);const back=page.locator('.public-back-button');await back.waitFor();await back.hover();await page.waitForTimeout(350)
  assert.equal(await back.evaluate(n=>getComputedStyle(n).translate),process.env.WORKSPACE_MOTION==='reduce'?'none':'4px 4px');assert((await back.evaluate(n=>getComputedStyle(n).boxShadow)).includes('1px 1px'))
  const before=await back.boundingBox();await page.mouse.down();await page.waitForTimeout(200);const pressed=await back.boundingBox();assert(Math.abs(pressed.x-before.x)<=2&&Math.abs(pressed.y-before.y)<=2,'no duplicated press translation');await page.mouse.move(0,0);await page.mouse.up();checks.push('back-button-press-'+path)
 }
 await page.goto(origin+'/rankings?view=data');await ready();await page.getByRole('button',{name:'覆盖详情',exact:true}).click();await page.getByRole('button',{name:'来源与规则',exact:true}).click();await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));await page.screenshot({path:fileURLToPath(new URL(`${live?'live':'local'}-expanded.png`,out)),fullPage:true})
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
 await writeFile(new URL(`${live?'live':'local'}-${process.env.WORKSPACE_MOTION||'normal'}.json`,out),JSON.stringify({checks,errors,writes},null,2));console.log(JSON.stringify({checks:checks.length,errors,writes}))
}catch(error){console.log(JSON.stringify({checks,errors,url:page.url(),body:(await page.locator('body').innerText()).slice(0,1000)}));throw error}
finally{await browser.close()}
