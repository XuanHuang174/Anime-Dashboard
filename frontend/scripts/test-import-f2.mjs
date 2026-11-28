// Real private local API; only the already-frozen upstream create response is substituted.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const f=JSON.parse(await readFile('../.tools/import-f2-fixture.json','utf8'))
assert.match(f.username,/^import-f2-/)
const base='http://127.0.0.1:5191',output='../.tools/import-f2-qa'
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'no-preference',acceptDownloads:true})
await context.addInitScript(({token,user_id})=>{localStorage.setItem('anime_journal_access_token',token);localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${user_id}`,'edit')},f)
const page=await context.newPage(),errors=[],writes=[]
page.setDefaultTimeout(25000);page.on('pageerror',error=>errors.push(error.message))
page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/apply/'))writes.push(request.postDataJSON())})
const api=async(path,method='get',body)=>{const r=await context.request[method](base+'/api/'+path,{headers:{Authorization:`Bearer ${f.token}`},...(body?{data:body}:{})});assert.equal(r.status(),200,await r.text());return r.json()}
const dialog=()=>page.getByRole('dialog',{name:'导入与同步',exact:true}),bangumi=()=>dialog().getByRole('region',{name:'Bangumi 来源核对'}),json=()=>dialog().getByRole('region',{name:'JSON 恢复差异'})
const item=name=>dialog().locator('.import-item').filter({has:page.getByText(name,{exact:true})})
async function open(tab='bangumi'){
  if(await page.getByRole('button',{name:/^☰ 菜单/}).isVisible())await page.getByRole('button',{name:/^☰ 菜单/}).click()
  await page.getByRole('button',{name:/^📦 数据管理/}).click()
  await page.getByRole('button',{name:tab==='json'?/^📥 JSON 恢复差异/:/^☁ 导入与同步/}).click()
  await dialog().waitFor()
}
try{
  await page.route('**/api/import-plans/',async route=>{const payload=route.request().postDataJSON();assert.equal(payload.uid,'synthetic-f2');const data=await api(`import-plans/${f.plan_id}/`);await route.fulfill({json:data})})
  await page.goto(base+'/dashboard');await page.locator('#dashboardPaginationTop').waitFor()
  await open();await dialog().getByLabel('Bangumi UID',{exact:true}).fill('synthetic-f2');await dialog().getByRole('button',{name:'读取来源并生成差异',exact:true}).click()
  await item(f.first_title).waitFor();assert.equal((await api('records/?page=1&page_size=12')).count,21)
  await item(f.first_title).getByRole('checkbox',{name:`选择${f.first_title}`,exact:true}).check()
  await item(f.first_title).getByLabel('本作处理方式').selectOption('source')
  await item(f.first_title).getByRole('checkbox',{name:'采用个人评价',exact:true}).check()
  assert.equal(await dialog().getByRole('button',{name:'核对本次取舍',exact:true}).isDisabled(),true)
  await item(f.first_title).getByRole('checkbox',{name:'确认清空本地的个人评价',exact:true}).check()
  await bangumi().getByRole('button',{name:'下一页',exact:true}).click()
  const newItem=dialog().locator('.import-item').filter({has:page.locator('.import-kind').filter({hasText:'新增'})})
  await newItem.getByRole('checkbox').check()
  assert.match(await dialog().locator('footer').innerText(),/已选 2 \/ 50/)
  await bangumi().getByRole('button',{name:'上一页',exact:true}).click()
  assert.equal(await item(f.first_title).getByRole('checkbox',{name:`选择${f.first_title}`,exact:true}).isChecked(),true)
  assert.equal(writes.length,0)
  for(const width of [320,390,844,1440]){
    await page.setViewportSize({width,height:1000});assert.equal(await dialog().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    await page.screenshot({path:`${output}/bangumi-${width}.png`})
  }
  await page.setViewportSize({width:390,height:1000})
  await dialog().getByRole('button',{name:'关闭',exact:true}).click()
  await page.waitForFunction(()=>document.activeElement?.textContent?.includes('菜单'))
  await open()
  assert.match(await dialog().locator('footer').innerText(),/已选 2 \/ 50/)
  // Server commits, response is lost: the UI must retry exactly that operation.
  let lose=true
  await page.route(`**/api/import-plans/${f.plan_id}/apply/`,async route=>{if(lose){lose=false;await route.fetch();await route.fulfill({status:502,json:{detail:'合成回执丢失'}})}else await route.continue()})
  await dialog().getByRole('button',{name:'核对本次取舍',exact:true}).click()
  await dialog().getByRole('group',{name:'确认应用取舍'}).getByRole('button',{name:'确认应用 2 部作品',exact:true}).click()
  await dialog().getByRole('button',{name:'重试原操作并核对结果',exact:true}).waitFor()
  await dialog().getByRole('button',{name:'关闭',exact:true}).click();await open()
  await dialog().getByRole('button',{name:'重试原操作并核对结果',exact:true}).waitFor()
  await dialog().getByRole('button',{name:'重试原操作并核对结果',exact:true}).click()
  await dialog().getByText('已确认 2 部作品的取舍。',{exact:true}).waitFor()
  assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1])
  const updated=await api(`records/${f.first_id}/`)
  assert.equal(updated.review,'');assert.equal(updated.personal_score,'9.5');assert.deepEqual(updated.custom_tags,['私人标记']);assert.equal((await api('records/?page=1&page_size=12')).count,22)
  // A fresh local edit after the frozen comparison yields 409 and preserves draft.
  const secondTitle=dialog().locator('.import-item').nth(1).locator('strong').first(),second=await secondTitle.innerText()
  await item(second).getByRole('checkbox',{name:`选择${second}`,exact:true}).check()
  const source=(await api(`import-plans/${f.plan_id}/`)).items[1]
  await api(`records/${source.record_id}/`,'patch',{review:'并发本地长评'})
  await dialog().getByRole('button',{name:'核对本次取舍',exact:true}).click();await dialog().getByRole('button',{name:'确认应用 1 部作品',exact:true}).click()
  await dialog().getByRole('alert').waitFor();await dialog().getByRole('button',{name:'核对结果并解除待确认',exact:true}).click();await dialog().getByText('原请求未应用，已阻止迟到写入，可重新核对后确认。',{exact:true}).waitFor();assert.match(await dialog().locator('footer').innerText(),/已选 1 \/ 50/)
  await dialog().getByRole('button',{name:'资料整理',exact:false}).click();await dialog().getByRole('button',{name:'核对标准作品',exact:true}).click()
  await dialog().waitFor({state:'hidden'});await page.getByRole('button',{name:/关闭/}).last().waitFor()
  await page.keyboard.press('Escape')
  // Return via the data menu, keep choices, then inspect a genuine JSON export.
  if(await page.getByRole('dialog').count()){
    const close=page.getByRole('button',{name:/关闭.*面板|关闭.*核对/}).last();if(await close.isVisible())await close.click()
  }
  await open('json')
  const backup=await api('export/');backup.records[0].review='JSON 完整恢复长评';backup.records.pop()
  await json().getByLabel('选择手账 JSON').setInputFiles({name:'synthetic-f2.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))})
  await json().getByRole('heading',{name:'整体恢复影响',exact:true}).waitFor()
  assert.equal(await json().getByRole('button',{name:'确认整体覆盖恢复',exact:true}).isDisabled(),true)
  await json().getByRole('checkbox').check();await api(`records/${f.first_id}/`,'patch',{review:'JSON 分页时本地变化'})
  await json().getByRole('button',{name:'下一页',exact:true}).click();await json().getByText('文件或当前手账已变化，请重新核对影响后确认。',{exact:true}).waitFor()
  assert.equal(await json().getByRole('checkbox').isChecked(),false)
  await json().getByRole('button',{name:/^将移除/}).click();await json().locator('.import-item').first().waitFor();assert.match(await json().innerText(),/整体恢复时会移除/)
  await json().getByRole('button',{name:/^全部 /}).click();await json().locator('.import-item').first().waitFor()
  await json().locator('details').first().locator('summary').click()
  for(const width of [320,390,844,1440]){await page.setViewportSize({width,height:1000});assert.equal(await dialog().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.screenshot({path:`${output}/json-${width}.png`})}
  const downloadPromise=page.waitForEvent('download');await json().getByRole('button',{name:'先导出当前 JSON 备份',exact:true}).click();assert.match((await downloadPromise).suggestedFilename(),/\.json$/)
  await dialog().getByRole('button',{name:'关闭',exact:true}).click();await open('json');assert.equal(await json().getByRole('heading',{name:'整体恢复影响'}).count(),1)
  await json().getByRole('checkbox').check();await json().getByRole('button',{name:'确认整体覆盖恢复',exact:true}).click();await json().getByText(/已整体恢复 21 部作品/).waitFor()
  assert.equal((await api('records/?page=1&page_size=12')).count,21)
  await dialog().getByRole('button',{name:'关闭',exact:true}).click()
  await page.getByRole('button',{name:/预览模式/}).click();assert.equal(await page.getByRole('button',{name:/^📦 数据管理/}).count(),0)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,checks:['cross-page choices','no write before confirm','explicit clearing','lost receipt original UUID','conflict draft kept','identity tool return','JSON removed list and fields','backup before restore','JSON complete restore','draft close and reopen','320/390/844/1440','preview isolation'],pageErrors:0}))
}catch(error){await page.screenshot({path:`${output}/failure.png`,fullPage:true});throw error}finally{await browser.close()}
