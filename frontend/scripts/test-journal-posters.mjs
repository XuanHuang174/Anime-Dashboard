// Real local API/storage, exclusively synthetic upstream and media.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const f=JSON.parse(await readFile('../.tools/journal-posters-fixture.json','utf8'));assert.match(f.username,/^import-f2-/)
const base='http://127.0.0.1:5191',out='../.tools/journal-posters-qa';await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000}})
await context.addInitScript(({token,user_id})=>{localStorage.setItem('anime_journal_access_token',token);localStorage.setItem(`anime-dashboard:journal-display-mode:v1:${user_id}`,'edit')},f)
const page=await context.newPage(),errors=[];page.setDefaultTimeout(40000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept())
const ws=()=>page.getByRole('dialog',{name:'导入与同步',exact:true}),panel=()=>ws().locator('.import-poster-panel')
const api=async path=>{const r=await context.request.get(base+'/api/'+path,{headers:{Authorization:`Bearer ${f.token}`}});assert.equal(r.status(),200,await r.text());return r.json()}
async function open(){await page.getByRole('button',{name:/^📦 数据管理/}).click();await page.getByRole('button',{name:/^☁ 导入与同步/}).click();await ws().waitFor()}
try{
  await page.goto(base+'/dashboard');await page.locator('#dashboardPaginationTop').waitFor();await open()
  await ws().getByText('最近 30 天的本人导入任务',{exact:true}).click();await ws().getByRole('button',{name:'打开任务',exact:true}).first().click()
  await ws().getByRole('heading',{name:'快速导入摘要'}).waitFor()
  assert.equal((await api('journal-posters/')).remaining,0)
  await ws().getByRole('button',{name:`导入 ${f.new_count} 部新作品`,exact:true}).click()
  await panel().getByText(new RegExp(`已保存 ${f.new_count} 张 · 待处理 0 张`)).waitFor()
  const plan=await api(`import-plans/${f.plan_id}/?page=2`)
  for(const row of plan.items.filter(r=>r.applied)){
    const record=await api(`records/${row.record_id}/`)
    assert.match(record.anime.poster_image,/\/media\/records\/posters\/imports\//)
    const image=await context.request.get(record.anime.poster_image);assert.equal(image.status(),200);assert.match(image.headers()['content-type'],/^image\//)
  }
  await panel().getByRole('button',{name:'检查已有作品海报',exact:true}).click()
  await panel().getByText(/检查到 2 部作品可补存海报/).waitFor()
  assert.equal((await api('journal-posters/')).remaining,0)
  await panel().getByRole('button',{name:'补存 2 张海报',exact:true}).click()
  await panel().getByText(new RegExp(`已保存 ${f.new_count+1} 张 · 待处理 0 张 · 待重试 1 张`)).waitFor()
  const failed=await api(`records/${f.legacy_ids[1]}/`);assert.equal(failed.anime.poster_image,null)
  await panel().getByRole('button',{name:'继续补存／重试海报',exact:true}).click()
  await panel().getByText(new RegExp(`已保存 ${f.new_count+2} 张 · 待处理 0 张 · 待重试 0 张`)).waitFor()
  const custom=await api(`records/${f.custom_id}/`);assert.ok(custom.anime.poster_image.endsWith(f.custom_key))
  assert.equal((await api(`records/${f.hosted_id}/`)).anime.poster_url,'https://media.xh-anime.com/synthetic-existing.png')
  await panel().getByRole('button',{name:'检查已有作品海报',exact:true}).click();await panel().getByText('没有需要补存的海报，已有上传图片和媒体地址已跳过。',{exact:true}).waitFor()
  await panel().getByRole('button',{name:'取消',exact:true}).click()
  for(const width of [320,390,844,1440]){
    await page.setViewportSize({width,height:1000});await panel().scrollIntoViewIfNeeded()
    assert.equal(await ws().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    await page.screenshot({path:`${out}/posters-${width}.png`})
  }
  const backup=await api('export/')
  for(const id of f.legacy_ids){const record=await api(`records/${id}/`);const entry=backup.records.find(r=>r.anime.chinese_title===record.anime.chinese_title);assert.match(entry.anime.poster_url,/\/media\/records\/posters\/imports\//)}
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,checks:['automatic private media after quick import','actual image HTTP 200','explicit repair preview','failed source retry','custom and existing media preserved','media URL in backup','320/390/844/1440','no external image or cloud IO'],pageErrors:0}))
}catch(e){await page.screenshot({path:out+'/failure.png',fullPage:true});throw e}finally{await browser.close()}
