import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const out=new URL('../../.tools/season-airing-qa/',import.meta.url)
await mkdir(out,{recursive:true})
let stale=false
const now=Date.now(),statuses=['scheduled','conflict','no_upcoming','weekday_only']
function response(){
 const observed=new Date(now-(stale?25:0)*3600000).toISOString()
 return {version:'public-season.c2.v1',options:{year:2026,quarter:10,view:'season',day:1,type:'',tag:'',sort:'release',page:1},
  results:statuses.map((status,i)=>({bangumi_id:100+i,title:`排程测试作品 ${i+1}`,original:'Test',season:'2026-10',type:'TV',cover:'',href:`/discover/${100+i}`,
   tags:['日常'],score:8,rating_count:100,collection_count:200,release:'2026-10-01',source_weekday:4,broadcast_time:null,broadcast_time_zone:null,
   airing:{status:status==='scheduled'&&stale?'stale':status,href:`/discover/${100+i}`,event:status==='scheduled'?{episode:11,start:new Date(now+86400000).toISOString(),channel_name:'TOKYO MX'}:null}})),
  reference_results:[],count:4,reference_count:0,page:1,pages:1,snapshot:'synthetic',reference_confirmed_ongoing:false,
  days:Array.from({length:7},(_,i)=>({weekday:i+1,count:0})),filters:{tags:['日常'],types:['TV','WEB']},
  calendar:{status:'fresh',observed_at:new Date(now).toISOString(),source_url:'https://api.bgm.tv/calendar',precise_times:false,available_for_selection:true},
  airing:{status:stale?'stale':'fresh',revision:1,observed_at:observed,timezone:'Asia/Shanghai',max_age_hours:24}}
}
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
const page=await context.newPage(),errors=[],requests=[]
page.on('pageerror',error=>errors.push(error.message))
await page.route('**/api/**',route=>{
 const path=new URL(route.request().url()).pathname
 if(!path.startsWith('/api/'))return route.continue()
 requests.push(path)
 return route.fulfill({status:path==='/api/season/'?200:404,contentType:'application/json',body:JSON.stringify(path==='/api/season/'?response():{})})
})
try{
 await page.goto(process.env.SEASON_QA_ORIGIN||'http://127.0.0.1:5198/season')
 const card=page.locator('[data-work-id="100"]')
 await card.getByText(/下集 第 11 集/).waitFor()
 assert.match(await card.locator('.season-card-weekday a').getAttribute('title'),/日本电视排程 · 北京时间 · TOKYO MX/)
 assert.equal(await card.getByRole('link',{name:/^查看放送/}).getAttribute('href'),'/discover/100')
 assert.match(await page.locator('[data-work-id="101"]').innerText(),/排程存在冲突/)
 assert.match(await page.locator('[data-work-id="102"]').innerText(),/暂无已公布/)
 assert.match(await page.locator('[data-work-id="103"]').innerText(),/分集时刻待确认/)
 assert.equal(requests.filter(p=>p==='/api/season/').length,1)
 assert.equal(requests.filter(p=>p.startsWith('/api/airing/')).length,0)
 const sources=page.locator('.season-checks .season-check');const left=await sources.nth(0).boundingBox(),right=await sources.nth(1).boundingBox();assert.ok(Math.abs(left.y-right.y)<2&&right.x>left.x)
 await page.screenshot({path:fileURLToPath(new URL('desktop.png',out)),fullPage:true})
 await page.setViewportSize({width:390,height:844})
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await page.screenshot({path:fileURLToPath(new URL('mobile.png',out)),fullPage:true})
 stale=true
 await page.reload()
 await page.locator('[data-work-id="100"]').getByText(/上次排程参考/).waitFor()
 assert.equal(await page.locator('[data-work-id="100"]').getByText(/下集/).count(),0)
 assert.deepEqual(errors,[])
 await writeFile(new URL('report.json',out),JSON.stringify({passed:true,checks:['fresh episode','conflict','no upcoming','weekday fallback','one batch request','no per-card airing requests','desktop','mobile no overflow','stale reference','no page errors']},null,2))
 console.log('Season airing browser checks: 10 passed')
}catch(error){
 console.log(JSON.stringify({errors,requests,body:(await page.locator('body').innerText()).slice(0,1800)}))
 throw error
}finally{await browser.close()}
