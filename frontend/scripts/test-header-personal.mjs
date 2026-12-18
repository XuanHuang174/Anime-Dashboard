import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const out=new URL('../../.tools/plus-h34-header/',import.meta.url);await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1600,height:1000},reducedMotion:'reduce'})
const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message))
let enabled=false,writes=0,fail=false
await context.route('**/api/**',route=>{
 const r=route.request(),url=new URL(r.url());if(!url.pathname.startsWith('/api/'))return route.continue()
 if(url.pathname==='/api/user/profile/'){
  if(r.method()==='PATCH'){writes++;if(fail)return route.fulfill({status:503,json:{detail:'合成保存失败'}});enabled=r.postDataJSON().is_push_enabled}
  return route.fulfill({json:{username:'synthetic',nickname:'XuanHuang',showcase_subtitle:'精心收录 2007 年至今的优质动漫作品，包含详细的题材分类、季度划分与主观评价等。',public_status:'private',is_push_enabled:enabled}})
 }
 return route.fulfill({json:{}})
})
const aligned=async()=>{
 const top=await page.locator('.journal-toolbar').boundingBox(),lower=await page.locator('.journal-primary-actions,.journal-recommendation-banner').boundingBox()
 assert.ok(Math.abs(top.x-lower.x)<2&&Math.abs(top.x+top.width-lower.x-lower.width)<2)
}
try{
 await page.goto('http://127.0.0.1:5198/scripts/qa-header.html')
 const personal=page.getByRole('button',{name:/个性化与功能/})
 await personal.waitFor();await aligned()
 const names=await page.locator('.journal-toolbar__items').locator(':scope > button').allTextContents()
 assert.match(names.join('|'),/返回首页.*个性化与功能.*数据管理.*寻找资源.*预览模式/)
 assert.equal(await page.getByRole('button',{name:/Bangumi 导入与同步/}).count(),1)
 const importButton=page.getByRole('button',{name:/Bangumi 导入与同步/}),addButton=page.getByRole('button',{name:/添加番剧/})
 const topBounds=await page.locator('.journal-toolbar').boundingBox(),importBounds=await importButton.boundingBox(),addBounds=await addButton.boundingBox()
 assert.ok(Math.abs(topBounds.x-importBounds.x)<2&&Math.abs(topBounds.x+topBounds.width-addBounds.x-addBounds.width)<2,'primary button edges match toolbar')
 assert.match(await addButton.innerText(),/Add New Anime/)
 const hover=async button=>{
   const shadow=await button.evaluate(e=>getComputedStyle(e).boxShadow)
   await button.hover()
   await page.waitForTimeout(200)
   const result=await button.evaluate(e=>{
     const s=getComputedStyle(e)
     return {background:s.backgroundColor,transform:s.transform,shadow:s.boxShadow}
   })
   assert.equal(result.shadow,shadow)
   return result
 }
 const importHover=await hover(importButton),addHover=await hover(addButton)
 assert.equal(importHover.background,'rgb(255, 218, 82)');assert.equal(addHover.background,'rgb(99, 218, 208)');assert.equal(addHover.transform,importHover.transform);assert.equal(addHover.shadow,importHover.shadow)
 assert.equal(await addButton.locator(':scope>span').first().evaluate(e=>getComputedStyle(e).transform),'none')
 const previewToggleHover=await hover(page.getByRole('button',{name:/预览模式/}))
 await page.mouse.move(0,900)

 await personal.click();await page.getByText('新番推送通知',{exact:true}).click();assert.equal(await page.getByRole('dialog').count(),0);await page.getByRole('switch',{name:'新番推送通知'}).click()
 await page.getByRole('dialog',{name:'开启新番推送？'}).waitFor();assert.equal(writes,0)
 await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(writes,0)
 await personal.click();await page.getByRole('switch',{name:'新番推送通知'}).click()
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await page.getByRole('dialog',{name:'开启新番推送？'}).waitFor({state:'hidden'});assert.equal(writes,1)
 await personal.click();await page.getByRole('switch',{name:'新番推送通知'}).waitFor()
 await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'修改展示副标题'}).click()
 await page.getByRole('switch',{name:'新番推送通知'}).waitFor();assert.equal(await page.getByRole('switch',{name:'新番推送通知'}).getAttribute('aria-checked'),'true')
 await page.getByRole('switch',{name:'新番推送通知'}).click();fail=true
 await page.getByRole('button',{name:'确认',exact:true}).click();await page.getByRole('alert').filter({hasText:'合成保存失败'}).waitFor()
 await page.getByRole('button',{name:'取消',exact:true}).click();await page.keyboard.press('Escape')
 await page.getByRole('button',{name:/预览模式/}).click();await page.getByRole('button',{name:/编辑模式/}).waitFor();await aligned()
 const order=await page.locator('.journal-toolbar__items').locator(':scope > button').allTextContents();assert.match(order.join('|'),/返回首页.*更多功能.*寻找资源.*编辑模式/);assert.equal(order.length,4)
 const editToggleHover=await hover(page.getByRole('button',{name:/编辑模式/}));assert.equal(previewToggleHover.background,'rgb(255, 245, 238)');assert.equal(editToggleHover.background,'rgb(255, 209, 102)');await page.mouse.move(0,900)
 const more=page.getByRole('button',{name:/更多功能/});await more.click()
 const menu=page.locator('.journal-dropdown-panel:not([hidden])');assert.match(await menu.innerText(),/浏览精选专栏[\s\S]*番剧共创宇宙[\s\S]*导出当前作品[\s\S]*评分样式与统计[\s\S]*新番推送通知[\s\S]*分享个人手账/)
 assert.equal(await menu.getByRole('link',{name:/番剧共创宇宙/}).evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 143, 171)')
 await page.screenshot({path:fileURLToPath(new URL('preview-menu.png',out)),fullPage:true});await page.keyboard.press('Escape')
 const centered=async(selector,width)=>assert.ok(await page.locator(selector).first().evaluate(el=>{
   const a=el.getBoundingClientRect(),b=el.parentElement.getBoundingClientRect()
   return a.width>0&&Math.abs(a.x+a.width/2-b.x-b.width/2)<2&&a.right<=b.right
 }),selector+' at '+width)
 for(const width of [1600,1440,1280,1024,845]){
   await page.setViewportSize({width,height:1000});await page.waitForTimeout(100)
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),JSON.stringify(await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,wide:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,5).map(e=>[e.className,e.getBoundingClientRect().width])}))))
   await centered('.journal-toolbar__items--preview .journal-dropdown-label',width)
   if(width>=1280){const title=page.locator('.journal-preview-identity h1>span:last-child');assert.ok(await title.evaluate(e=>e.getBoundingClientRect().height<parseFloat(getComputedStyle(e).lineHeight)*1.6),'preview title must stay one line')}
   await page.screenshot({path:fileURLToPath(new URL(`preview-${width}.png`,out)),fullPage:true})
 }
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:/编辑模式/}).click();await page.getByRole('button',{name:/预览模式/}).waitFor()
 for(const width of [320,390,600,696,768,845,1024,1280,1440,1600]){
   await page.setViewportSize({width,height:1000});await page.waitForTimeout(100)
   for(const action of ['import','add'])await centered('.journal-'+action+'-cta>span:nth-child(2)',width)
 }
 for(const width of [1280,1440,1600]){
   await page.setViewportSize({width,height:1000});await page.waitForTimeout(100)
   assert.ok(await page.locator('.journal-personal-edit-layout h1').evaluate(e=>e.scrollWidth<=e.clientWidth),'edit title must not be truncated')
   const left=await page.locator('.journal-personal-edit-layout>:first-child').boundingBox(),area=await page.locator('.journal-personal-edit-layout').boundingBox()
   assert.ok(left.width>=area.width*.48,'left identity needs half the available width')
   await page.screenshot({path:fileURLToPath(new URL(`edit-${width}.png`,out)),fullPage:true})
 }
 await page.getByRole('button',{name:/预览模式/}).click();await page.getByRole('button',{name:/编辑模式/}).waitFor()

 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:/☰ 菜单/}).click()
 await page.getByRole('button',{name:/更多功能/}).click();await page.getByRole('switch',{name:'新番推送通知'}).waitFor()
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),JSON.stringify(await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,wide:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,5).map(e=>[e.className,e.getBoundingClientRect().width])}))))
 await page.screenshot({path:fileURLToPath(new URL('mobile.png',out)),fullPage:true})
 assert.deepEqual(errors,[]);console.log('Header: order, alignment, shared push save/cancel/error, preview and mobile passed')
}catch(e){console.log((await page.locator('body').innerText()).slice(0,2500));console.log(errors);throw e}finally{await browser.close()}
