// Real loopback API and UI; serve-import-f3-e2e.py supplies synthetic upstream.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const f=JSON.parse(await readFile('../.tools/import-f3-fixture.json','utf8'))
assert.match(f.username,/^import-f2-/)
const base='http://127.0.0.1:5191',out='../.tools/import-experience-qa'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
await context.addInitScript(({token,user_id})=>{
  localStorage.setItem('anime_journal_access_token',token)
  localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${user_id}`,'edit')
},f)
const page=await context.newPage(),errors=[]
page.setDefaultTimeout(40000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept())
const ws=()=>page.getByRole('dialog',{name:'导入与同步',exact:true})
const api=async(path,method='get',body)=>{
  const response=await context.request[method](base+'/api/'+path,{headers:{Authorization:`Bearer ${f.token}`},...(body?{data:body}:{})})
  assert.equal(response.status(),200,await response.text());return response.json()
}
async function open(){
  const menu=page.getByRole('button',{name:/^☰ 菜单/});if(await menu.isVisible())await menu.click()
  await page.getByRole('button',{name:/^📦 数据管理/}).click()
  await page.getByRole('button',{name:/^☁ 导入与同步/}).click();await ws().waitFor()
}
async function idle(){await page.waitForFunction(()=>!document.querySelector('.import-workspace [aria-busy="true"]')&&document.querySelector('.import-workspace footer')?.textContent.includes('草稿已保存到本人任务'))}
async function visibleFooter(){
  const box=await ws().locator('footer').boundingBox();assert.ok(box.y>=0&&box.y+box.height<=1001)
  assert.equal(await ws().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
}
try{
  await page.goto(base+'/dashboard');await page.locator('#dashboardPaginationTop').waitFor();await open()
  await page.mouse.click(5,5);assert.equal(await ws().isVisible(),true)
  await ws().getByText('最近 30 天的本人导入任务',{exact:true}).click()
  await ws().getByRole('button',{name:'打开任务',exact:true}).first().click()
  await ws().getByRole('heading',{name:'快速导入摘要'}).waitFor()
  const before=(await api('records/?page=1&page_size=12')).count
  const quick=ws().getByRole('button',{name:/^导入 \d+ 部新作品$/})
  const count=Number((await quick.innerText()).match(/\d+/)[0]);assert.ok(count>0)
  await quick.click()
  await ws().getByText(`本次已导入 ${count} / ${count} 部新作品。已有手账内容保持原样。`,{exact:true}).waitFor()
  assert.equal((await api('records/?page=1&page_size=12')).count,before+count)
  await ws().getByRole('button',{name:'详细同步 · 核对已有作品',exact:true}).click()
  await ws().getByRole('button',{name:'勾选本页可处理作品',exact:true}).click();await idle()
  assert.equal(await ws().locator('.import-results details[open]').count(),0)
  await ws().getByRole('navigation',{name:'导入差异顶部分页',exact:true}).getByRole('button',{name:'下一页',exact:true}).click()
  assert.match(await ws().locator('footer').innerText(),/已选 20 \/ 50/)
  await ws().getByRole('navigation',{name:'导入差异顶部分页',exact:true}).getByRole('button',{name:'上一页',exact:true}).click()
  await ws().getByRole('button',{name:'查看更新摘要',exact:true}).click()
  await ws().getByRole('group',{name:'确认更新摘要',exact:true}).waitFor();await visibleFooter()
  await ws().getByRole('button',{name:'继续核对',exact:true}).click()
  const first=ws().locator('.import-results .import-item').first()
  await first.locator('summary').click();await first.getByLabel('本作处理方式').selectOption('source')
  await first.getByRole('checkbox',{name:'采用个人评分',exact:true}).check();await idle()
  await ws().getByRole('button',{name:'查看更新摘要',exact:true}).click()
  await ws().getByRole('button',{name:'确认应用 20 部作品',exact:true}).click();await idle()
  assert.equal((await api(`records/${f.first_id}/`)).personal_score,'8.0')
  await ws().getByText('下载本次导入结果',{exact:true}).click()
  const centered=await ws().locator('.import-report label').evaluate(label=>{
    const box=label.getBoundingClientRect(),input=label.querySelector('input').getBoundingClientRect()
    return Math.abs(box.y+box.height/2-input.y-input.height/2)<1
  });assert.equal(centered,true)
  const raw=await api('export/')
  // Simulate an old backup with a private renamed title and no portable proof.
  raw.records[0].anime.chinese_title='旧备份中自行修改的名称'
  delete raw.records[0].anime.identity_reference
  delete raw.records[0].anime.identity_correction
  await ws().getByRole('button',{name:/JSON 整体恢复/}).click()
  await ws().getByLabel('选择手账 JSON').setInputFiles({name:'synthetic-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))})
  const ack=()=>ws().getByRole('checkbox',{name:/我已核对恢复影响/})
  await ack().waitFor();await visibleFooter()
  assert.ok(await ack().evaluate(el=>el.closest('footer')!==null))
  await ack().check()
  await ws().getByRole('navigation',{name:'JSON 差异顶部分页',exact:true}).getByRole('button',{name:'下一页',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.import-ack input')?.checked===true)
  for(const width of [320,390,844,1440]){
    await page.setViewportSize({width,height:1000});await visibleFooter()
    assert.equal(await ws().locator('.import-ack').evaluate(label=>{
      const box=label.getBoundingClientRect(),input=label.querySelector('input').getBoundingClientRect()
      return Math.abs(box.y+box.height/2-input.y-input.height/2)<1
    }),true)
    await page.screenshot({path:`${out}/json-${width}.png`})
  }
  await api(`records/${f.first_id}/`,'patch',{review:'JSON 预览后修改，必须重新确认'})
  await ws().getByRole('navigation',{name:'JSON 差异顶部分页',exact:true}).getByRole('button',{name:'上一页',exact:true}).click()
  await ws().getByText('文件或当前手账已变化，请重新核对影响后确认。',{exact:true}).waitFor()
  assert.equal(await ack().isChecked(),false)
  await ack().check();await ws().getByRole('button',{name:'确认整体覆盖恢复',exact:true}).click()
  await ws().getByText(`已整体恢复 ${raw.records.length} 部作品。`,{exact:true}).waitFor()
  await ws().getByRole('button',{name:/从 Bangumi 导入／同步/}).click()
  await ws().getByLabel('Bangumi UID',{exact:true}).fill('synthetic-f3')
  const created=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/import-plans/'&&r.request().method()==='POST')
  await ws().getByRole('button',{name:'读取 Bangumi 收藏',exact:true}).click()
  const job=(await (await created).json()).id
  await page.waitForFunction(()=>{const p=document.querySelector('progress[aria-label="来源读取进度"]');return p&&p.value===p.max},null,{timeout:120000})
  await ws().getByRole('button',{name:'详细同步 · 核对已有作品',exact:true}).click()
  let result=await api(`import-plans/${job}/`)
  assert.equal(result.counts.needs_review,1)
  const weak=ws().locator('.import-results .import-item').first()
  await weak.getByRole('button',{name:'确认匹配此手账记录',exact:true}).click()
  await ws().getByRole('group',{name:'确认作品匹配',exact:true}).waitFor()
  await ws().getByRole('button',{name:'确认匹配并刷新比较',exact:true}).click()
  await ws().getByText('已确认作品匹配，请核对更新摘要；手账内容保持原样。',{exact:true}).waitFor()
  result=await api(`import-plans/${job}/`)
  assert.equal(result.counts.needs_review||0,0);assert.equal(result.items[0].comparison.baseline_reset,true)
  assert.equal((await api(`records/${result.items[0].record_id}/`)).anime.chinese_title,'旧备份中自行修改的名称')
  await ws().getByRole('button',{name:'勾选本页可处理作品',exact:true}).click();await idle()
  assert.equal(await ws().locator('.import-results details[open]').count(),0)
  await page.screenshot({path:out+'/restored-detail-1440.png'})
  await ws().getByRole('button',{name:'清除已选与更新设置',exact:true}).click();await idle()
  await ws().getByRole('button',{name:/资料整理/}).click()
  await ws().getByRole('button',{name:'核对标准作品',exact:true}).click()
  const identity=page.getByRole('dialog',{name:'核对标准作品',exact:true});await identity.waitFor()
  await page.mouse.click(5,5);assert.equal(await identity.isVisible(),true)
  await page.keyboard.press('Escape');await ws().waitFor()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,checks:['backdrop stays open','quick real import','bulk stays collapsed','cross-page choices','fixed update summary','private checkbox centered','fixed JSON action','ack survives paging and resets on changed snapshot','actual JSON restore then new Bangumi import','identity return','320/390/844/1440 no overflow'],pageErrors:0}))
}catch(e){await page.screenshot({path:out+'/failure.png',fullPage:true});throw e}finally{await browser.close()}
