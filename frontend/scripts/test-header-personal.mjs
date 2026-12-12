import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const out=new URL('../../.tools/header-personal-qa/',import.meta.url);await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1600,height:1000},reducedMotion:'reduce'})
const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message))
let enabled=false,writes=0,fail=false
await context.route('**/api/**',route=>{
 const r=route.request(),url=new URL(r.url());if(!url.pathname.startsWith('/api/'))return route.continue()
 if(url.pathname==='/api/user/profile/'){
  if(r.method()==='PATCH'){writes++;if(fail)return route.fulfill({status:503,json:{detail:'合成保存失败'}});enabled=r.postDataJSON().is_push_enabled}
  return route.fulfill({json:{username:'synthetic',nickname:'布局测试',showcase_subtitle:'合成数据',public_status:'private',is_push_enabled:enabled}})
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
 assert.equal(await page.getByRole('button',{name:/导入与同步/}).count(),1)
 await personal.click();await page.getByRole('button',{name:/新番推送通知：已关闭/}).click()
 await page.getByRole('dialog',{name:'开启新番推送？'}).waitFor();assert.equal(writes,0)
 await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(writes,0)
 await personal.click();await page.getByRole('button',{name:/新番推送通知：已关闭/}).click()
 await page.getByRole('button',{name:'确认',exact:true}).click()
 await page.getByRole('dialog',{name:'开启新番推送？'}).waitFor({state:'hidden'});assert.equal(writes,1)
 await personal.click();await page.getByRole('button',{name:/新番推送通知：已开启/}).waitFor()
 await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'修改展示副标题'}).click()
 await page.getByRole('switch',{name:'新番推送通知'}).waitFor();assert.equal(await page.getByRole('switch',{name:'新番推送通知'}).getAttribute('aria-checked'),'true')
 await page.getByRole('switch',{name:'新番推送通知'}).click();fail=true
 await page.getByRole('button',{name:'确认',exact:true}).click();await page.getByRole('alert').filter({hasText:'合成保存失败'}).waitFor()
 await page.getByRole('button',{name:'取消',exact:true}).click();await page.keyboard.press('Escape')
 await page.getByRole('button',{name:/预览模式/}).click();await page.getByRole('button',{name:/编辑模式/}).waitFor();await aligned()
 await page.screenshot({path:fileURLToPath(new URL('preview.png',out)),fullPage:true})
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:/☰ 菜单/}).click()
 await page.getByRole('button',{name:/个性化与功能/}).click();await page.getByRole('button',{name:/新番推送通知：已开启/}).waitFor()
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.screenshot({path:fileURLToPath(new URL('mobile.png',out)),fullPage:true})
 assert.deepEqual(errors,[]);console.log('Header: order, alignment, shared push save/cancel/error, preview and mobile passed')
}catch(e){console.log((await page.locator('body').innerText()).slice(0,2500));console.log(errors);throw e}finally{await browser.close()}
