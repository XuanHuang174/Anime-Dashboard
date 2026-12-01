import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5194',out='../.tools/creator-polish-qa'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[]
page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept())
await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
try{
  await page.goto(base+'/tests/fixtures/creatorPolish.html')
  const grid=page.locator('.rec-grid .rec-card-actions'),footer=page.locator('.rec-detail-actions')
  assert.equal(await grid.locator('button').count(),4)
  const positions=await grid.locator('button').evaluateAll(nodes=>nodes.map(n=>{const b=n.getBoundingClientRect();return {x:b.x,y:b.y}}))
  assert.equal(positions[2].y,positions[3].y);assert.ok(positions[2].x<positions[3].x)
  assert.deepEqual(await footer.locator('button').allTextContents(),['🧲 寻找资源','以这部找相似','▤ 收录到片单','⚑ 观看安排','+ 加入想看','关闭详情 ↗'])
  const left=await footer.locator('button').first().boundingBox(),right=await footer.locator('button').last().boundingBox()
  assert.ok(right.x>left.x+500)
  const dialog=page.getByRole('dialog',{name:'收录到私人片单'})
  await page.getByRole('button',{name:'重复收录',exact:true}).click()
  await dialog.getByLabel('目标片单',{exact:true}).selectOption('11111111-1111-4111-8111-111111111111')
  await dialog.getByRole('button',{name:'已在该片单中',exact:true}).waitFor()
  assert.ok(await dialog.getByRole('button',{name:'已在该片单中',exact:true}).isDisabled())
  assert.equal(await page.evaluate(()=>polishWrites.length),0)
  await dialog.getByLabel('目标片单',{exact:true}).selectOption('22222222-2222-4222-8222-222222222222')
  assert.ok(await dialog.getByRole('button',{name:'确认收录 1 部作品',exact:true}).isEnabled())
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await dialog.getByRole('button',{name:'放弃并关闭收录',exact:true}).click()
  await page.getByRole('button',{name:'混合收录',exact:true}).click()
  await dialog.getByLabel('目标片单',{exact:true}).selectOption('11111111-1111-4111-8111-111111111111')
  await dialog.getByRole('button',{name:'勾选本页全部候选',exact:true}).click()
  await dialog.getByText('本次所选已有 1 部收录，可新增 1 部。',{exact:false}).waitFor()
  await dialog.getByRole('button',{name:'确认收录 1 部作品',exact:true}).click()
  await dialog.getByRole('heading',{name:/新增收录 1 部作品，另有 1 部已收录/}).waitFor()
  await dialog.getByRole('button',{name:'完成',exact:true}).click()
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:1000})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.screenshot({path:`${out}/layout-${width}.png`})
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({result:'passed',checks:['card grid','footer DOM and visual order','duplicate preflight','change target','mixed receipt','1440/390/320'],screenshots:out}))
}finally{await browser.close()}
