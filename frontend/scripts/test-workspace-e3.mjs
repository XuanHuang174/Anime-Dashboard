import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const base='http://127.0.0.1:5196',backend='http://127.0.0.1:8075'
const f=JSON.parse(await readFile('../.tools/workspace-e3-fixture.json','utf8'))
assert.match(f.users.owner.username,/^workspace-e3-owner-/)
const art=await readFile('public/artwork/koisinu-6cf3513aac2f56b6-480.webp')
const browser=await chromium.launch({channel:'msedge',headless:true}),errors=[]
const setup=async(user)=>{
  const c=await browser.newContext({viewport:{width:1440,height:1000}})
  if(user)await c.addInitScript(u=>{localStorage.setItem('anime_journal_access_token',u.access);localStorage.setItem('anime_journal_refresh_token',u.refresh)},user)
  await c.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===base&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:backend+u.pathname+u.search})});if(u.hostname==='media.example.test')return route.fulfill({contentType:'image/webp',body:art});return route.continue()})
  const p=await c.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>errors.push(e.message));return{c,p}
}
const {c,p}=await setup(f.users.owner)
const api=async path=>{const r=await c.request.get(backend+'/api/'+path,{headers:{Authorization:`Bearer ${f.users.owner.access}`}});assert.equal(r.status(),200);return r.json()}
const id=n=>1902700000+n,entryURL=n=>`/api/discovery/${id(n)}/entry/`
const button=(name,root=p)=>root.getByRole('button',{name,exact:true})
const pop=()=>p.locator('.discovery-status-popover:popover-open')
const openCard=async n=>{await p.goto(`${base}/discover?q=${id(n)}`);await p.locator('.discovery-entry-trigger').waitFor()}
const choose=async status=>{await p.locator('.discovery-entry-trigger').first().click();await button(status,pop()).click()}
const dialog=()=>p.getByRole('dialog',{name:'记入我的手账',exact:true})
await mkdir('../.tools/workspace-e3-qa',{recursive:true})
try{
  await openCard(4);await choose('看过');await button('确认记为看过',dialog()).waitFor()
  await dialog().getByLabel('个人评分（可选）',{exact:true}).fill('9.1')
  const bodies=[];let lost=false
  await p.route('**'+entryURL(4),async route=>{
    if(route.request().method()!=='POST')return route.fallback()
    bodies.push(route.request().postDataJSON())
    if(!lost){lost=true;const result=await route.fetch({url:backend+entryURL(4)});assert.equal(result.status(),200);return route.fulfill({status:500,json:{detail:'synthetic lost response'}})}
    return route.fallback()
  })
  await button('确认记为看过',dialog()).click();await button('重试原收录操作',dialog()).click();await dialog().waitFor({state:'detached'});await p.locator('.discovery-entry-trigger').filter({hasText:'看过'}).waitFor();assert.deepEqual(bodies[0],bodies[1])
  const saved=(await api(`discovery/${id(4)}/entry/`)).record;assert.equal(saved.watch_revision,0);assert.equal(saved.watched_eps,0);assert.equal(saved.total_eps,0);assert.equal(saved.personal_score,'9.1')
  await choose('搁置');await button('确认记为搁置',dialog()).click();await dialog().waitFor({state:'detached'});assert.equal((await api(`discovery/${id(4)}/entry/`)).record.personal_score,'9.1')
  await openCard(1);await choose('在看');await button('确认记为在看',dialog()).waitFor();await dialog().getByLabel('已看集数（可选）',{exact:true}).fill('3');await button('确认记为在看',dialog()).click();await dialog().waitFor({state:'detached'})
  const old=await api(`records/${f.records['1']}/`);assert.equal(old.review,'E3 必须保留的私人长评');assert.equal(old.personal_score,'9.3');assert.equal(old.watched_eps,3)
  await openCard(5);await choose('想看');await p.locator('.discovery-entry-trigger').filter({hasText:'想看'}).waitFor();assert.equal((await api(`discovery/${id(5)}/entry/`)).record.watch_status,'plan')
  await p.goto(`${base}/discover/${id(6)}`);const top=p.locator('.discovery-detail-actions');await button('看过',top).waitFor();await top.locator('.entry-detail-buttons').getByRole('button',{name:'看过',exact:true}).click();await button('确认记为看过',top).waitFor();await top.getByLabel('总集数（可选）',{exact:true}).fill('12');await top.locator('.entry-detail-buttons').getByRole('button',{name:'在看',exact:true}).click();await button('确认记为在看',top).waitFor();assert.equal(await top.getByLabel('总集数（可选）',{exact:true}).inputValue(),'12');assert.equal(await p.getByRole('dialog').count(),0)
  await top.getByLabel('已看集数（可选）',{exact:true}).fill('1');await top.getByLabel('总集数（可选）',{exact:true}).fill('12');await button('确认记为在看',top).click();await top.locator('.discovery-entry-form').waitFor({state:'detached'});assert.equal((await api(`discovery/${id(6)}/entry/`)).record.watch_status,'watching')
  const views=[['catalog',`/discover?q=${id(7)}`],['season',`/season?year=${f.year}&quarter=${f.quarter}`],['week',`/season?view=week&year=${f.year}&quarter=${f.quarter}`],['ranking','/rankings'],['overview','/rankings?view=data'],['pick','/pick']]
  for(const [name,path]of views){
    await p.goto(base+path)
    if(name==='pick'){await button('帮我选三部').click()}
    await p.locator('.discovery-entry-trigger').first().waitFor()
    for(const [width,height]of [[320,740],[390,740],[768,1000],[1440,1000]]){
      await p.setViewportSize({width,height});await p.emulateMedia({reducedMotion:width===390?'reduce':'no-preference'})
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${name} ${width} overflow`)
      const trigger=p.locator('.discovery-entry-trigger').first();await trigger.click();await pop().waitFor();assert.equal(await pop().evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1}),true)
      await p.screenshot({path:`../.tools/workspace-e3-qa/${name}-${width}.png`});await p.keyboard.press('Escape');await pop().waitFor({state:'hidden'})
    }
    if(['catalog','season','week','ranking','overview'].includes(name))assert.equal(await p.locator('.public-home-nav nav a[aria-current]').count(),1)
    if(name==='catalog')assert.ok(await p.locator('.discovery-opening a[href="/pick"]').isVisible())
  }
  await p.goto(base+'/');await p.getByRole('link',{name:'帮我选三部',exact:true}).waitFor();assert.equal(await p.getByRole('link',{name:'帮我选三部',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 230, 109)')
  // Correction context is public ID + named module, with no URL query capture.
  await p.goto(`${base}/discover/${id(6)}`);await p.locator('.discovery-detail-actions').getByRole('link',{name:'资料纠错',exact:true}).click();await p.getByRole('heading',{name:'反馈与建议',exact:true}).waitFor()
  assert.equal(await p.getByLabel('反馈类型',{exact:true}).inputValue(),'data');assert.equal(await p.getByLabel('相关模块',{exact:true}).inputValue(),'catalog');assert.equal(await p.getByRole('checkbox').isChecked(),false)
  await p.getByLabel('问题描述',{exact:true}).fill('E3 合成反馈：作品简介存在待核对内容。');await p.getByLabel('联系邮箱（可选）',{exact:true}).fill('e3@example.test')
  await button('我的反馈').click();await p.getByText('当前没有反馈记录。',{exact:true}).waitFor();await button('写反馈').click();assert.equal(await p.getByLabel('问题描述',{exact:true}).inputValue(),'E3 合成反馈：作品简介存在待核对内容。')
  await button('← 返回上一页').click();await button('继续填写反馈').click();assert.equal(await p.getByLabel('联系邮箱（可选）',{exact:true}).inputValue(),'e3@example.test')
  await button('核对反馈内容').click();await p.getByText('未附带诊断信息',{exact:true}).waitFor();await button('返回修改反馈').click();await p.getByRole('checkbox').check();await button('核对反馈内容').click()
  const submissions=[];let lostFeedback=false
  await p.route('**/api/site-feedback/',async route=>{if(route.request().method()!=='POST')return route.fallback();submissions.push(route.request().postDataJSON());if(!lostFeedback){lostFeedback=true;const result=await route.fetch({url:backend+'/api/site-feedback/'});assert.equal(result.status(),200);return route.fulfill({status:500,json:{detail:'synthetic lost feedback response'}})}return route.fallback()})
  await button('确认提交反馈').click();await button('重试原反馈提交').click();await p.getByRole('heading',{name:'反馈已收到',exact:true}).waitFor();assert.deepEqual(submissions[0],submissions[1]);assert.deepEqual(Object.keys(submissions[0].diagnostics).sort(),['module','version','viewport'])
  assert.equal(await p.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true)
  await button('我的反馈').click();await p.getByText('E3 合成反馈：作品简介存在待核对内容。',{exact:true}).waitFor();const history=await api('site-feedback/');assert.equal(history.count,1)
  const staff=await setup(f.users.staff);await staff.p.goto(base+'/admin-dashboard/feedback');await button('处理这条反馈',staff.p.locator('.feedback-record').filter({hasText:history.results[0].receipt})).click();const review=staff.p.getByRole('dialog',{name:'处理反馈',exact:true});await review.getByLabel('管理员反馈处理状态',{exact:true}).selectOption('resolved');await review.getByLabel('给提交者的回复',{exact:true}).fill('E3 合成反馈已核对并处理。');await review.getByLabel('反馈内部备注',{exact:true}).fill('E3 内部备注不可出现在用户端');await button('保存反馈处理',review).click();await review.waitFor({state:'detached'})
  await p.bringToFront();await button('刷新反馈列表').click();await p.getByText('E3 合成反馈已核对并处理。',{exact:true}).waitFor();assert.equal(await p.getByText('E3 内部备注不可出现在用户端',{exact:true}).count(),0);await staff.c.close()
  const guest=await setup();await guest.p.goto(base+'/feedback');await guest.p.getByLabel('问题描述',{exact:true}).fill('E3 访客合成反馈：界面测试问题。');await button('核对反馈内容',guest.p).click();await button('确认提交反馈',guest.p).click();await guest.p.getByRole('heading',{name:'反馈已收到',exact:true}).waitFor();assert.equal(await button('我的反馈',guest.p).count(),0);await guest.c.close()
  assert.deepEqual(errors,[]);console.log('E3 passed: four journal states, preserved existing data, unknown dates, original-operation retries, six views at four widths, E2 entry visibility, correction context, guest/owner feedback and staff reply privacy.')
}finally{await browser.close()}
