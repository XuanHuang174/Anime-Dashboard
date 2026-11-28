// Actual local API, including create/scan. Server supplies a synthetic upstream only.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const f=JSON.parse(await readFile('../.tools/import-f3-fixture.json','utf8'));assert.match(f.username,/^import-f2-/)
const base='http://127.0.0.1:5191',out='../.tools/import-f3-qa';await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'no-preference',acceptDownloads:true})
await context.addInitScript(({token,user_id})=>{localStorage.setItem('anime_journal_access_token',token);localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${user_id}`,'edit')},f)
const page=await context.newPage(),errors=[];page.setDefaultTimeout(40000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept())
const ws=()=>page.getByRole('dialog',{name:'导入与同步',exact:true}),item=name=>ws().locator('.import-item').filter({has:page.getByText(name,{exact:true})})
const api=async(path,method='get',body)=>{const response=await context.request[method](base+'/api/'+path,{headers:{Authorization:`Bearer ${f.token}`},...(body?{data:body}:{})});assert.equal(response.status(),200,await response.text());return response.json()}
async function open(){
  const menu=page.getByRole('button',{name:/^☰ 菜单/});if(await menu.isVisible())await menu.click()
  await page.getByRole('button',{name:/^📦 数据管理/}).click();await page.getByText('从 Bangumi 导入收藏 · JSON 恢复 · 资料整理',{exact:true}).waitFor()
  await page.getByRole('button',{name:/^☁ 导入与同步/}).click();await ws().waitFor()
}
async function reopen(){await page.reload();await page.locator('#dashboardPaginationTop').waitFor();await open();await ws().locator('.import-history > details > summary').first().click();await ws().getByRole('button',{name:'打开任务',exact:true}).first().click();await item(f.first_title).waitFor()}
async function saved(){await page.waitForFunction(()=>{const text=document.querySelector('.import-workspace footer')?.textContent;return text?.includes('草稿已保存到本人任务')})}
try{
  await page.goto(base+'/dashboard');await page.locator('#dashboardPaginationTop').waitFor();await open()
  await ws().getByLabel('Bangumi UID',{exact:true}).fill('synthetic-f3')
  const created=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/import-plans/'&&r.request().method()==='POST')
  await ws().getByRole('button',{name:'读取来源并生成差异',exact:true}).click();const job=(await (await created).json()).id
  await page.waitForFunction(()=>document.querySelector('progress[aria-label="来源读取进度"]')?.value>=1)
  await ws().getByRole('button',{name:'暂停读取并保存进度',exact:true}).click();await ws().getByRole('button',{name:'恢复本任务',exact:true}).waitFor()
  await reopen();assert.equal((await api(`import-plans/${job}/`)).paused,true)
  await ws().getByRole('button',{name:'恢复本任务',exact:true}).click();await ws().getByRole('button',{name:'继续读取剩余来源',exact:true}).click()
  await ws().getByRole('button',{name:'暂停任务',exact:true}).waitFor();await item(f.first_title).waitFor()
  await item(f.first_title).getByRole('checkbox',{name:`选择${f.first_title}`,exact:true}).check()
  await item(f.first_title).getByLabel('本作处理方式').selectOption('source');await item(f.first_title).getByRole('checkbox',{name:'采用个人评价',exact:true}).check()
  assert.equal(await ws().getByRole('button',{name:'核对本次取舍',exact:true}).isDisabled(),true)
  assert.match(await item(f.first_title).innerText(),/上次确认的本地值/)
  await item(f.first_title).getByRole('checkbox',{name:'已核对双方修改，确认采用来源的个人评价',exact:true}).check();await saved()
  await reopen();assert.equal(await item(f.first_title).getByRole('checkbox',{name:`选择${f.first_title}`,exact:true}).isChecked(),true)
  assert.equal(await item(f.first_title).getByRole('checkbox',{name:'已核对双方修改，确认采用来源的个人评价',exact:true}).isChecked(),true)
  for(const width of [320,390,844,1440]){await page.setViewportSize({width,height:1000});await item(f.first_title).locator('.import-baseline').scrollIntoViewIfNeeded();assert.equal(await ws().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.screenshot({path:`${out}/conflicts-${width}.png`})}
  await ws().getByRole('navigation',{name:'导入差异分页'}).getByRole('button',{name:'下一页',exact:true}).click()
  await ws().locator('.import-item').filter({has:page.locator('.import-kind').filter({hasText:'新增'})}).getByRole('checkbox').check();await saved()
  await page.setViewportSize({width:390,height:1000});await ws().getByRole('button',{name:'关闭',exact:true}).click();await open();assert.match(await ws().locator('footer').innerText(),/已选 2 \/ 50/)
  let lose=true
  await page.route(`**/api/import-plans/${job}/apply/`,async route=>{if(lose){lose=false;await route.fetch();await route.fulfill({status:502,json:{detail:'合成已提交回执丢失'}})}else await route.continue()})
  await ws().getByRole('button',{name:'核对本次取舍',exact:true}).click();await ws().getByRole('button',{name:'确认应用 2 部作品',exact:true}).click()
  await ws().getByRole('button',{name:'重试原操作并核对结果',exact:true}).waitFor();await reopen()
  assert.equal((await api(`import-plans/${job}/`)).applied,2);assert.equal((await api(`records/${f.first_id}/`)).review,'F3 来源后来修改的评价')
  assert.equal(await ws().getByRole('button',{name:'重试原操作并核对结果',exact:true}).count(),0)
  // Later personal content is protected while the pristine new record can undo.
  await api(`records/${f.first_id}/`,'patch',{review:'F3 应用后又填写的新长评'})
  await ws().getByText('最近 1 个应用批次与条件撤销',{exact:true}).click();await ws().getByRole('button',{name:'条件撤销本批',exact:true}).click();await ws().getByRole('button',{name:'确认条件撤销',exact:true}).click()
  await ws().getByText('条件撤销完成：恢复 0 部，移除新增 1 部，保留后续修改 1 部。',{exact:true}).waitFor()
  assert.equal((await api('records/?page=1&page_size=12')).count,21);assert.equal((await api(`records/${f.first_id}/`)).review,'F3 应用后又填写的新长评')
  let download=page.waitForEvent('download');await ws().getByRole('button',{name:'下载导入结果',exact:true}).click();let file=await download;await file.saveAs(out+'/summary.json')
  const summary=JSON.parse(await readFile(out+'/summary.json','utf8'));assert.equal(summary.includes_private_values,false);assert.equal(JSON.stringify(summary).includes('F3 本地后来'),false)
  assert.deepEqual(summary.operations[0].undo_receipt.results.map(r=>r.status),['skipped','removed'])
  await ws().getByRole('checkbox',{name:'下载时包含私人字段前后值（默认不包含）',exact:true}).check()
  download=page.waitForEvent('download');await ws().getByRole('button',{name:'下载导入结果',exact:true}).click();file=await download;await file.saveAs(out+'/private.json')
  assert.equal(JSON.parse(await readFile(out+'/private.json','utf8')).includes_private_values,true)
  await page.screenshot({path:out+'/undo-390.png'})
  // Prepared request reaches durable storage; actual application does not reach
  // the server until the exact original body is recovered after a full reload.
  const second=ws().locator('.import-item').nth(1);await second.getByRole('checkbox').check();await saved()
  await page.unroute(`**/api/import-plans/${job}/apply/`);const requests=[];let drop=true
  await page.route(`**/api/import-plans/${job}/apply/`,async route=>{requests.push(route.request().postDataJSON());if(drop){drop=false;await route.fulfill({status:502,json:{detail:'合成请求未到达'}})}else await route.continue()})
  await ws().getByRole('button',{name:'核对本次取舍',exact:true}).click();await ws().getByRole('button',{name:'确认应用 1 部作品',exact:true}).click();await ws().getByRole('button',{name:'重试原操作并核对结果',exact:true}).waitFor()
  await reopen();await ws().getByRole('button',{name:'重试原操作并核对结果',exact:true}).click();await ws().getByText('已确认 1 部作品的取舍。',{exact:true}).waitFor();assert.deepEqual(requests[0],requests[1])
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,checks:['clear Bangumi menu text','actual create and serial source scan','pause and refresh resume','server draft across reload','specific conflict confirmation','cross-page selection','mobile menu return','committed receipt recovery after reload','conditional undo skips later edits','private opt-in report','320/390/844/1440'],pageErrors:0}))
}catch(e){await page.screenshot({path:out+'/failure.png',fullPage:true});throw e}finally{await browser.close()}
