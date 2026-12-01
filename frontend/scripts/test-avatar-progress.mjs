import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:8792',out='../.tools/avatar-progress-qa'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[]
page.on('pageerror',e=>errors.push(e.message))
await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
try{
  await page.goto(base+'/');await page.locator('#percent').filter({hasText:'50.0%'}).waitFor()
  assert.equal(await page.locator('#saved').innerText(),'235')
  assert.match(await page.locator('#coverage').innerText(),/850/)
  const file='../.tools/avatar-progress-qa-control.json',state=JSON.parse(await readFile(file,'utf8'))
  state.worker_status='complete';state.task.resolved=500;state.task.counts={saved:471,no_image:29};state.coverage_after={hosted:1042,no_image:58,not_found:0,total:10805}
  await writeFile(file,JSON.stringify(state))
  await page.locator('#percent').filter({hasText:'100.0%'}).waitFor()
  assert.equal(await page.locator('#state').innerText(),'已完成')
  assert.equal(await page.locator('#saved').innerText(),'471')
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:1000})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.screenshot({path:`${out}/progress-${width}.png`,fullPage:true})
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({result:'passed',checks:['polling updates','counts and scope coverage','completion','1440/390/320','no external resources'],screenshots:out}))
}finally{await browser.close()}
