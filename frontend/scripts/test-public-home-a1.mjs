// Actual AppRouter, components and login flow. All API data is synthetic;
// writes are intercepted and no deployed backend is contacted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { airingWeek, civilDay, shiftDay } from '../src/utils/airing.js'
import { seriesPage } from '../tests/fixtures/seriesContract.js'
import { creditsCapability, creditsSummary } from '../tests/fixtures/creditsContract.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = process.env.PUBLIC_HOME_TEST_URL || 'http://127.0.0.1:5194'
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
const output = new URL('../../.tools/plus-h34-qa/', import.meta.url)
await mkdir(output, { recursive: true })
const token = 'synthetic.' + Buffer.from(JSON.stringify({ user_id: 41001 })).toString('base64url') + '.fixture'
const records = [
  { id: 71, anime: { id: 901, chinese_title: 'A1 合成公开作品', japanese_title: 'Synthetic A1', airing_period: '2026-10', base_tags: ['日常'], poster_url: '' }, personal_score: '9.2', watch_status: 'completed', watch_status_display: '看过', watched_eps: 12, total_eps: 12, review: '仅供本机验收的公开感想。', custom_tags: [] },
  { id: 72, anime: { id: 902, chinese_title: 'A1 合成奇幻作品', japanese_title: 'Synthetic Fantasy', airing_period: '2020-7', base_tags: ['奇幻'], poster_url: '' }, personal_score: '8.8', watch_status: 'watching', watch_status_display: '在看', watched_eps: 3, total_eps: 12, review: '', custom_tags: [] },
]
const report = { checks: [], errors: [] }
const check = (name, value) => {
  assert.ok(value, name)
  report.checks.push(name)
  if (process.env.HOME_QA_TRACE) console.log(name)
}
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
const calls = []
let heldCatalog, heldSeason
let profileUnauthorized = false
let failArtwork = false
let failLocalArtwork = false
let failingHomeSection = ''
let emptyHome = false
let customSelection
let extraColumn = false
let revokedHomeRecord = false
const artworkManifest = JSON.parse(await readFile(new URL('../src/data/siteArtwork.json', import.meta.url), 'utf8'))
const artworkFiles = Object.values(artworkManifest).flatMap(image => image.variants)
const homeRows = Array.from({ length: 6 }, (_, index) => ({ id: 71 + index, anime_id: 901 + index,
  title: index === 0 ? 'A1 合成公开作品' : `A2 合成公开记录 ${index}`, original: `Synthetic ${index}`,
  period: '2026-10', cover: origin + artworkManifest.home.variants[0].fallback, score: '9.2', status: '看过',
  tags: ['日常'], excerpt: '这是仅用于本机验收的公开感想，验证摘要与完整记录的衔接。', href: `/showcase?record=${71 + index}&page_size=24` }))
const featured = { id: 301, chinese_title: 'A2 合成精选作品', japanese_title: 'Synthetic column',
  poster_url: origin + artworkManifest.home.variants[0].fallback, review: '本机合成的已审核推荐内容。', tags: ['日常'], score: '9.1', watch_status: 'completed' }

let swapFails=false,branchMode=false,pickDelay, resumePick, pickConflict=false
let rankingMode = 'ready', rankingDelay
function rankingFixture(url) {
  const options = Object.fromEntries(url.searchParams)
  options.min_votes = Number(options.min_votes)
  const results = rankingMode === 'empty' ? [] : ['海边邮局', '星轨列车', '夏日列车与星空下的约定', '第四部'].map((title, i) => ({
    title, original: '', season: '', type: 'TV', cover: '', tags: [], bangumi_id: 81+i,
    href: '/discover/' + (81+i), rank: i+1, rating_count: 1200-i*100,
    score: (options.board === 'score' ? 9.5 : 9.1) - i/10, collection_count: 12345-i*100,
    metric_status: { rating: 'verified', collection: 'verified' }
  }))
  return { version: 'public-rankings.d1.v1', kind: 'list', options, context: 'fixture',
    source: { snapshot: 'a'.repeat(64), revision: 1, live: false, archive_at: '2026-12-01T00:00:00Z',
      computed_at: '2026-12-05T00:00:00Z', archive_name: 'fixture.zip', as_of: '2026-12-05' },
    policy: { official_rank: false, private_data_used: rankingMode === 'private', realtime_heat: false },
    catalog_coverage: { public_count: 10 }, filters: { regions: ['日本'], tags: [], types: [], min_votes: [100] },
    count: results.length, eligible_count: results.length, matching_count: 10, page: 1, pages: 1, page_size: 20, results }
}

let scheduleDelay,releaseSchedule
let broadcastMode = 'fresh'
function broadcastFixture(url) {
  const date = url.searchParams.get('date'), day = Number(url.searchParams.get('day'))
  const item = { bangumi_id: 71, title: '夏日列车与星空下的约定', original: '', season: '', type: 'TV',
    cover: '', href: '/discover/71', tags: [], score: null }
  const common = { page: 1, pages: 1, snapshot: '', reference_count: 0, filters: { tags: [] } }
  const observed_at = new Date().toISOString()
  if (day) return { ...common, version: 'public-season.c2.v1', count: 1,
    options: { year: 2026, quarter: 10, view: 'week', day }, reference_results: [], reference_confirmed_ongoing: false,
    days: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, count: 1 })),
    calendar: { status: 'fresh', precise_times: false, available_for_selection: true, observed_at, source_url: 'https://api.bgm.tv/calendar' },
    results: [{ ...item, source_weekday: day, broadcast_time: null, broadcast_time_zone: null }] }
  const stale = broadcastMode === 'stale'
  const results = broadcastMode === 'empty' ? [] : ['海边邮局', '星轨列车', item.title].map((title, i) => ({
    item: { ...item, title, bangumi_id: 71+i, href: '/discover/' + (71+i) }, date, kind: 'broadcast',
    key: 'airing:' + (71+i) + ':4', episode: 4, channels: [], changed: false, state: stale ? 'reference' : 'scheduled',
    start: date + 'T2' + i + ':00:00+08:00', end: date + 'T2' + i + ':30:00+08:00'
  }))
  if (broadcastMode === 'timeline') {
    for (const [i,row] of results.entries()) {
      row.channel='TOKYO MX'
      row.changed=i===1
      row.channels=[{name:row.channel,start:row.start,source_url:'https://cal.syoboi.jp/tid/10/time'}]
      row.item.cover=origin + artworkManifest.home.variants[0].fallback
    }
    results[1].item.title='星轨列车与夜空下的约定 第二季'
  }
  const week = url.searchParams.get('span') === 'week'
  const start = week ? airingWeek(date)[0] : date
  if (week && date==='2026-12-31' && results.length) {
    Object.assign(results[2],{date:'2027-01-01',start:'2027-01-01T20:00:00+08:00',end:'2027-01-01T20:30:00+08:00'})
  }
  return { ...common, version: 'public-airing.f2.v1', today: civilDay(), period_start: start, period_end: shiftDay(start, week?7:1),
    options: { tz: 'Asia/Shanghai' }, references: [], reference_page: 1, reference_pages: 1, results, count: results.length,
    source: { status: stale ? 'stale' : 'fresh', precise_ready: !stale, observed_at:broadcastMode==='timeline'?'2026-12-15T19:00:00+08:00':observed_at } }
}

let releaseBoards
const initialBoards = new Promise(resolve => { releaseBoards = resolve })
await context.route('**/*', async route => {
  const url = new URL(route.request().url())
  const artwork = artworkFiles.find(image => image.src === url.href || image.fallback === url.pathname)
  if (artwork) {
    if (url.hostname === 'media.xh-anime.com' && failArtwork || url.origin === origin && failLocalArtwork) return route.abort()
    return route.fulfill({ contentType: 'image/webp', body: await readFile(new URL('../public' + artwork.fallback, import.meta.url)) })
  }
  if (!url.pathname.startsWith('/api/') && url.origin !== origin) {
    return ['cdn.tailwindcss.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)
      ? route.continue() : route.abort()
  }
  if (!url.pathname.startsWith('/api/')) return route.continue()
  const path = url.pathname.slice(5)
  if(path==='airing/')await scheduleDelay
  if (path === 'airing/' || path === 'rankings/') await initialBoards
  calls.push({ path, method: route.request().method(), query: url.search })
  if (path === `home/${failingHomeSection}/`) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: '本机合成分区故障' }) })
  let data = { count: 0, results: [], next: null, previous: null }, status = 200
  if (path.startsWith('quick-pick/')) {
    const filters={tags:['日常','治愈','喜剧','校园','恋爱','百合','科幻','奇幻','音乐'],types:['TV','WEB','OVA','剧场版']}
    data={version:'quick-pick.e2.v1',contracts:['quick-pick.g8.v2'],filters}
    if(path!=='quick-pick/options/'){
      await pickDelay
      if(swapFails&&url.searchParams.has('keep'))return route.fulfill({status:503,json:{detail:'synthetic outage'}})
      if(pickConflict)return route.fulfill({status:409,json:{detail:'expired'}})
      const mine=path==='quick-pick/v2/mine/'
      const items=rankingFixture(url).results.slice(0,3)
      Object.assign(items[0],{original:'海辺の郵便局',release:'2025-04-03',tags:['日常','音乐','校园']})
      const partial=url.searchParams.get('keep')==='3'
      const lastGroup=partial||url.searchParams.get('cursor')==='more'
      const third=items[2]
      if(lastGroup)items.splice(0,3,rankingFixture(url).results[3])
      if(partial)items.push(third)
      Object.assign(data,{version:'quick-pick.g8.v2',slots:partial?[1,3]:lastGroup?[1]:[1,2,3],remaining:lastGroup?0:1,group:lastGroup?2:1,source:mine?'mine':'public',owner_id:mine?41001:null,
        conditions:{tag:url.searchParams.get('tag'),type:url.searchParams.get('type')},
        cursor:lastGroup?'more':'fixture',next:lastGroup?null:'more',count:4,seen:lastGroup?4:3,policy:{writes:false,personalized:false},
        results:items.map((r,i)=>mine?{...r,key:'mine:'+(71+i),bangumi_id:null,record_id:71+i,href:'/dashboard?record='+(71+i),score:null}
          :{...r,key:'public:'+r.bangumi_id,record_id:null})})
      if(branchMode){
        const group=url.searchParams.has('progress')?3:lastGroup?2:1
        const ids=group===1?[1,2,3]:group===2?[4,5,6]:[1,7,8]
        Object.assign(data,{group,count:8,seen:Math.min(group*3,8),remaining:Math.max(8-group*3,0),slots:[1,2,3],
          cursor:['','fixture','more','branch'][group],next:group===3?null:'more',
          results:ids.map(id=>({...data.results[0],key:'public:'+id,bangumi_id:id,href:'/discover/'+id,title:'候选'+id}))})
      }
    }
  }
  else if (path === 'rankings/') {
    if (rankingDelay) await rankingDelay
    data = rankingFixture(url)
    if (rankingMode === 'paged') {
      const pageNumber = Number(url.searchParams.get('page') || 1)
      const results = Array.from({length:20},(_,i)=>{
        const rank=(pageNumber-1)*20+i+1
        return {...data.results[i%4],rank,bangumi_id:100+rank,href:'/discover/'+(100+rank)}
      })
      Object.assign(data,{page:pageNumber,pages:5,results,count:100,eligible_count:100,matching_count:100})
      data.catalog_coverage.public_count=100
    }
  }
  else if (path === 'rankings/overview/') {
    if (rankingDelay) await rankingDelay
    data = rankingFixture(url)
    const n = rankingMode==='empty' ? 0 : data.options.sample==='eligible' ? 4 : 10
    const rated = n===10 ? 7 : n
    const missing = n-rated
    const representatives = rankingMode==='no-rep' ? [] : data.results.map(row=>({...row,rank:null}))
    Object.assign(data,{kind:'overview', matching_count:n===0?0:10, eligible_count:n===0?0:4,
      results:representatives, representative_count:representatives.length,
      representative_policy:{minimum_votes:100,order:'merit',released_only:true,limit:4},
      statistics:{sample_count:n,rated_count:rated,topic_denominator:n,topics_overlap:true,
        years:[{year:2025,count:n}],decades:[{from:2020,count:n}],
        topics:['日常','奇幻','治愈','校园','喜剧','恋爱','冒险','科幻','音乐'].map((tag,i)=>({tag,count:Math.max(0,n-i)})),
        year_unknown:0,topics_unknown:0,region_unknown:0,collection_unknown:0,rating_unverified:missing/3,
        scores:[...Array.from({length:10},(_,i)=>({key:i+'-'+(i+1),count:i===8?rated:0})),
          ...['unrated','missing','unverified'].map(key=>({key,count:missing/3}))],
        rating_counts:[{key:'100-499',count:n}]}})
  }
  else if (path === 'rankings/explore/') {
    data=rankingFixture(url)
    const count=data.options.tag==='音乐'?2:data.options.score_band==='8-9'?7:10
    const results=Array.from({length:count},(_,i)=>({...data.results[i%4],rank:null,
      bangumi_id:101+i,href:'/discover/'+(101+i)}))
    Object.assign(data,{kind:'explore',results,count,matching_count:count,eligible_count:Math.min(4,count)})
  }
  else if (path === 'rankings/mine/') {
    data = rankingFixture(url)
    Object.assign(data, { journal_scope:'hide_completed', journal_version:'owner-rankings.d3.v1',
      owner_id:41001, eligible_count:10, public_count:10 })
    data.policy.private_data_used = true
    data.results.forEach((item,i)=>{item.rank=[2,4,7,10][i]})
  }
  else if (path === 'airing/' && broadcastMode === 'error') status = 503
  else if (path === 'recommendations/series/93/workspace/') data = seriesPage({source:93})
  else if (path === 'recommendations/capabilities/') data = {credits:creditsCapability}
  else if (path === 'recommendations/credits/subjects/93/') data = creditsSummary(93, url.searchParams.has('expanded'))
  else if (path === 'airing/93/') {
    url.searchParams.set('date', civilDay())
    data = broadcastFixture(url)
    const date = shiftDay(civilDay(), 1)
    const row = { ...data.results[0], kind:'broadcast', date, episode: 8, state:'scheduled', changed:false, channels:[],
      item:{bangumi_id:93, title:'合成作品 13', original:'', season:'', type:'TV', cover:'', href:'/discover/93', tags:[], score:8.7},
      key:'airing:93:8', start:date+'T20:00:00+08:00', end:date+'T20:30:00+08:00' }
    data.source = { status:'fresh', precise_ready:true, observed_at:new Date().toISOString(),
      window:[civilDay()+'T00:00:00+08:00',shiftDay(date,30)+'T00:00:00+08:00'] }
    data.results = [row]
    data.count = 1
    data.next_episode = row
  }
  else if (path === 'airing/' || path === 'season/' && url.searchParams.has('day')) data = broadcastFixture(url)
  else if (path === 'season/') {
    if (heldSeason) await heldSeason
    const fixture = new URL(url)
    fixture.searchParams.set('day', '1')
    data = broadcastFixture(fixture)
    data.options.view = 'season'
    data.filters.tags = ['日常','治愈','校园','音乐']
    data.airing = { status:'fresh', timezone:'Asia/Shanghai', max_age_hours:24, revision:1, observed_at:new Date().toISOString() }
    const event = { episode:11, start:new Date(Date.now()+86400000).toISOString(), channel_name:'AT-X' }
    data.results = ['scheduled','missing','stale','conflict','cancelled','no_upcoming'].map((status,i) => ({
      ...data.results[0], bangumi_id:81+i, href:'/discover/'+(81+i),
      title:i === 1 ? '夏日列车与星空下的约定 · 一段很长很长的旅途' : '合成作品 '+(i+1),
      original:i === 2 ? '合成作品 3' : '夜空を越える列車と夏の日の約束',
      release:i === 1 ? '2026-10' : '2026-10-01', tags:['日常','校园','治愈'],
      cover:i === 0 ? origin + artworkManifest.home.variants[0].fallback : '',
      score:i === 1 ? null : 8.7, rating_count:[23818,null,41,1200,800,200][i],
      airing:{ status, event:['scheduled','stale'].includes(status) ? event : null, href:'/discover/'+(81+i) }
    }))
    data.count = data.results.length
  }
  else if (path === 'discovery/') {
    if (heldCatalog) await heldCatalog
    const query = url.searchParams.get('q')
    const results = Array.from({ length: 24 }, (_, i) => ({
      title: i === 1 ? '夏日列车与星空下的约定 · 一段很长很长的旅途' : '合成作品 ' + (i + 1),
      original: i === 0 ? '合成作品 1' : '夜空を越える列車と夏の日の約束', season: '', type: 'TV',
      cover: i === 0 ? origin + artworkManifest.home.variants[0].fallback : '', tags: ['日常', '校园', '治愈'],
      bangumi_id: 81 + i, href: '/discover/' + (81 + i), score: i === 1 ? null : 8.7,
      rating_count: [23818, null, 41][i] ?? (i === 1 ? null : 1200),
      release: ['2026-10-01', '2027-04', '2024', ''][i] ?? '2026-10-01',
      release_state: i === 1 ? 'upcoming' : i === 2 ? 'uncertain' : 'released'
    }))
    data = { version: 'public-discovery.v1', results, filters: { tags: ['日常','音乐','校园','科幻','冒险'], types: ['TV','WEB'] }, next: 'fixture-next', previous: null,
      policy: query ? { release: 'all', min_votes: '0' } : { region: '日本', ranking_released_only: true, min_votes: '100' } }
  }
  else if (path === 'discovery/81/') data = { version: 'public-discovery.v1', item: {
    bangumi_id: 81, title: '合成作品 1', original: '', season: '', type: 'TV', cover: '', tags: ['校园'], score: 8.7,
    href: '/discover/81', synopsis: '', source_url: 'https://bgm.tv/subject/81'
  } }
  else if (path === 'discovery/93/') data = { version: 'public-discovery.v1', item: {
    bangumi_id: 93, title: '合成作品 13 · 夏日列车与星空下的约定', original: '夜空を越える列車と夏の日の約束',
    cover: '', tags: ['校园', '日常'], type: 'TV', season: '', score: 8.7, rating_count: 41,
    release: '2026-10-01', release_state: 'released',
    href: '/discover/93', synopsis: '夏天的最后一班列车驶过山谷，沿途的风景让人想起很久以前的约定。'.repeat(16), source_url: 'https://bgm.tv/subject/93'
  } }
  else if (path === 'discovery/journal/') data = {
    version: 'discovery-journal.v1', owner_id: 41001,
    results: url.searchParams.get('ids').split(',').map((id, i) => ({
      bangumi_id: Number(id), record_id: i === 1 ? 71 : null, watch_status: i === 1 ? 'completed' : null
    }))
  }
  else if (path === 'home/selection/') data = { owner: { username: 'XHcode', avatar: origin + artworkManifest.home.variants[0].fallback },
    selection: emptyHome ? null : customSelection ?? { kind: 'theme', title: '日常里的喜欢', reason: '仅供本地验收的主题选页。', records: homeRows.slice(0, 3), href: '/showcase?quick_filter=99&page_size=24#showcasePaginationTop' } }
  else if (path === 'home/records/') data = { results: emptyHome ? [] : homeRows }
  else if (path === 'showcase-filters/') data = { results: [{ id: 99, name: '日常里的喜欢', tags: ['日常'], match_mode: 'any', sort_order: 0, watch_statuses: [], score_state: 'any', review_state: 'any' }], count: 1, next: null }
  else if (path === 'home/featured/') {
    data = { results: emptyHome ? [] : [{ id: 301, title: featured.chinese_title, cover: featured.poster_url, excerpt: featured.review, href: '/featured?entry=301' }] }
    if (extraColumn) data.results.push({ id: 302, title: '星轨列车', cover: featured.poster_url, excerpt: '从车窗里望出去，沿途的风景都是写给故乡的信。', href: '/featured?entry=302' })
  }
  else if (path === 'showcase/71/') { status = revokedHomeRecord ? 404 : 200; data = revokedHomeRecord ? { detail: '本机合成已撤下记录' } : records[0] }
  else if (path === 'featured/') data = { results: [featured], count: 1, next: null }
  else if (path === 'featured/301/') data = featured
  else if (path === 'token/') data = { access: token, refresh: 'synthetic-refresh' }
  else if (path === 'token/refresh/') { status = 401; data = { detail: '合成过期会话' } }
  else if (path === 'user/profile/') {
    status = profileUnauthorized ? 401 : 200
    data = profileUnauthorized ? { detail: '合成过期会话' } : { id: 41001, username: 'SyntheticUser', nickname: '合成用户', journal_title: 'A1 合成手账', journal_subtitle: '本机合成数据', public_status: 'private' }
  } else if (path === 'showcase-profile/') data = { username: 'SyntheticOwner', nickname: '合成主理人' }
  else if (path === 'public-journal/users/' && url.searchParams.get('search') === 'SyntheticOwner') data = { count: 1, next: null, results: [{ username: 'SyntheticOwner', nickname: '合成公开用户' }] }
  else if (path.endsWith('/stats/')) data = {}
  else if (path.endsWith('/filter-options/')) data = { tags: ['日常', '奇幻'], years: ['2026', '2020'], quick_filters: [] }
  else if (['showcase/', 'records/', 'public-journal/users/SyntheticOwner/records/'].includes(path)) {
    let results = records
    if (url.searchParams.get('search')) results = results.filter(row => row.anime.chinese_title.includes(url.searchParams.get('search')))
    data = { count: results.length, results, next: null, previous: null }
  } else if (path === 'public-journal/users/SyntheticOwner/') data = { username: 'SyntheticOwner', nickname: '合成公开用户', journal_title: 'A1 合成公开手账' }
  else if (path.startsWith('recommendations/')) { status = 503; data = { detail: '合成推荐暂不可用' } }
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
})

const page = await context.newPage()
page.setDefaultTimeout(18000)
page.on('pageerror', error => report.errors.push(error.message))
try {
  await page.goto(origin + '/')
  await page.locator('#home-title').waitFor()
  check('home-cover-and-ticket-colors', await page.locator('.public-home-opening').evaluate(opening => {
    const color = selector => getComputedStyle(opening.querySelector(selector)).backgroundColor
    return color('.public-home-hero') === 'rgb(255, 253, 250)'
      && color('.public-home-stripe') === 'rgb(78, 205, 196)'
      && color('.public-home-ring') === 'rgb(255, 171, 193)'
      && color('.public-home-personal') === 'rgb(255, 225, 234)'
  }))
  check('anonymous-home-loads-without-any-private-or-catalog-reads', !calls.some(call => /^(user\/|records\/|showcase\/|recommendations\/)/.test(call.path)))
  const navigation = page.getByRole('navigation', { name: '网站导航' })
  const panel = page.locator('.home-broadcast')
  const ranks = page.locator('.home-ranks')
  const board = name => ranks.getByRole('button', { name, exact: true }).click()
  const boards = page.locator('.home-boards')
  await boards.locator('.hb-skeleton').nth(1).waitFor()
  check('board-skeletons-reduced-motion', await boards.locator('.hb-skeleton').evaluateAll(nodes =>
    nodes.every(node => node.children.length === 3 && !node.getAnimations().length)))
  await boards.screenshot({ path: fileURLToPath(new URL('loading.png', output)) })
  const sizes = async () => {
    const heights = {}
    for (const width of [320, 390, 768, 960, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      heights[width] = await boards.evaluate(el => el.offsetHeight)
    }
    return heights
  }
  const loading = await sizes()
  releaseBoards()
  await ranks.getByText(/9.1 分/).waitFor()
  await panel.locator('.hb-list a').first().waitFor()
  const ready = await sizes()
  console.log({ loading, ready })
  check('boards-keep-height', Object.keys(loading).every(width => Math.abs(loading[width] - ready[width]) <= 1))
  check('rankings-only-default-public-top-three', calls.filter(c => c.path.startsWith('rankings/')).length === 1
    && await ranks.locator('.hb-list a').count() === 3
    && await ranks.locator('.hb-list a').first().getAttribute('href') === '/discover/81')
  await board('评分')
  await ranks.getByText(/9.5 分/).waitFor()
  check('rankings-score-threshold', calls.some(c => c.path === 'rankings/' && c.query.includes('board=score') && c.query.includes('min_votes=100')))
  await board('关注')
  await ranks.getByText(/12,345/).waitFor()
  check('rankings-follow-no-vote-filter', calls.some(c => c.path === 'rankings/' && c.query.includes('board=follow') && c.query.includes('min_votes=0')))
  await ranks.locator('.hb-foot a').last().click()
  await page.locator('.rankings-page[data-ready="true"]').waitFor()
  check('rankings-opens-matching-list', new URL(page.url()).searchParams.get('view') === 'follow')
  await page.goBack()
  await ranks.getByText(/12,345/).waitFor()
  check('rankings-restore-selection', await ranks.getByRole('button', { name: '关注' }).getAttribute('aria-pressed') === 'true')
  rankingMode = 'empty'
  await board('评分')
  await ranks.getByText(/暂无符合/).waitFor()
  rankingMode = 'private'
  await board('口碑')
  await ranks.getByText('重试').waitFor()
  check('rankings-reject-private-response', !await ranks.locator('.hb-list a').count())
  rankingMode = 'ready'
  await ranks.getByText('重试').click()
  await ranks.getByText(/9.1 分/).waitFor()
  const chooseDay = name => panel.getByRole('button', { name, exact: true }).click()
  await panel.locator('.hb-list a').first().waitFor()
  const wake=async tab=>tab.evaluate(()=>{for(let i=0;i<4;i++){window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))}})
  const airingCount=()=>calls.filter(c=>c.path==='airing/').length
  const homeReads=airingCount()
  await wake(page)
  await page.waitForTimeout(160)
  check('h1-home-focus',homeReads===airingCount()&&await panel.locator('.hb-list').isVisible())
  check('broadcast-public-only', !calls.some(call => call.path === 'airing/mine/' || call.path === 'season/'))
  await chooseDay('明天')
  await panel.getByText('20:00').waitFor()
  check('broadcast-date-and-details', (await panel.locator('.hb-foot a').getAttribute('href')).includes('date=' + shiftDay(civilDay(), 1))
    && await panel.locator('.hb-list a').count() === 3 && await panel.locator('.hb-list a').first().getAttribute('href') === '/discover/71')
  await panel.screenshot({ path: fileURLToPath(new URL('broadcast.png', output)) })
  await page.locator('.home-boards').screenshot({ path: fileURLToPath(new URL('boards.png', output)) })
  broadcastMode = 'stale'
  await chooseDay('后天')
  await panel.getByText('来源星期参考').waitFor()
  check('broadcast-stale-hides-time-and-episode', !/20:00|第 4 集/.test(await panel.locator('.hb-body').textContent()))
  broadcastMode = 'empty'
  await chooseDay('今天')
  await panel.getByText(/暂未收录/).waitFor()
  broadcastMode = 'error'
  await chooseDay('明天')
  await panel.getByText('重试').waitFor()
  broadcastMode = 'fresh'
  await panel.getByText('重试').click()
  await panel.getByText('20:00').waitFor()
  check('broadcast-retry', await panel.locator('.hb-list a').count() === 3)
  await page.setViewportSize({ width: 320, height: 900 })
  await panel.screenshot({ path: fileURLToPath(new URL('broadcast-320.png', output)) })
  await ranks.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await ranks.screenshot({ path: fileURLToPath(new URL('ranks-320.png', output)) })
  check('rankings-mobile-fits', await ranks.evaluate(el => el.scrollWidth <= el.clientWidth))
  check('broadcast-mobile-fits', await panel.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1440, height: 900 })
  await panel.locator('.hb-foot a').click()
  await page.locator('.airing-workspace[data-span="day"] .airing-clock').first().waitFor()
  check('broadcast-opens-selected-day', new URL(page.url()).searchParams.get('date') === shiftDay(civilDay(), 1))
  await page.goBack()
  await panel.getByText('20:00').waitFor()
  check('broadcast-back-keeps-day', await panel.getByText('明天').getAttribute('aria-pressed') === 'true')
  const ticket = page.locator('.public-home-personal')
  const journal = ticket.locator('.public-home-action')
  check('explore-offers-public-pick-without-loading-results',
    await page.locator('#explore').getByRole('link', { name: '帮我选三部' }).getAttribute('href') === '/pick'
    && await ticket.locator('a').count() === 1
    && !calls.some(call => call.path.startsWith('quick-pick/')))
  check('home-navigation-offers-season-and-rankings', await navigation.getByRole('link').count() === 5
    && await navigation.getByText('本季新番').getAttribute('href') === '/season'
    && await navigation.getByText('榜单').getAttribute('href') === '/rankings')
  await page.locator('.public-home-character').evaluate(image => image.decode())
  check('home-artwork-is-responsive-r2-and-high-priority', await page.locator('.public-home-character').evaluate(image => image.currentSrc.startsWith('https://media.xh-anime.com/site-artwork/koisinu/') && image.srcset.includes('480w') && image.fetchPriority === 'high'))
  await page.getByRole('link', { name: '发现动画', exact: true }).click()
  await page.waitForURL(origin + '/discover')
  await page.locator('#discovery-title').waitFor()
  check('discovery-navigation-points-to-public-directory', await page.locator('#discovery-title').isVisible())
  const cards = page.locator('.discovery-card')
  await cards.first().locator('img.is-loaded').waitFor()
  check('c1-score-and-source', await cards.first().locator('.catalog-score').innerText().then(s => s.includes('8.7'))
    && (await cards.first().locator('.discovery-card-meta').innerText()).includes('Bangumi · 23,818 人评分'))
  check('c1-precise-dates', await cards.evaluateAll(nodes => ['2026-10-01 · TV', '2027-04 · TV · 待播', '2024 · TV · 放送待确认', '日期待补 · TV']
    .every((expected, i) => nodes[i].querySelector('.discovery-card-meta span').textContent === expected)))
  check('c1-missing-and-small-samples', await cards.nth(1).locator('.catalog-score').innerText() === '暂无评分'
    && (await cards.nth(2).innerText()).includes('样本较少'))
  check('c1-no-redundant-original', await cards.first().locator('.catalog-original').count() === 0
    && await cards.nth(1).locator('.catalog-original').count() === 1)
  const cover = cards.first().locator('.discovery-cover-link')
  await cover.hover()
  check('c1-reduced-motion', await cover.locator('img').evaluate(el => getComputedStyle(el).transform === 'none'))
  const current = navigation.locator('[aria-current]')
  const navColor = link => link.evaluate(el => getComputedStyle(el).backgroundColor)
  const pickTool = page.locator('.discovery-opening a[href="/pick"]')
  const searchButton = page.locator('.discovery-search button')
  const selectedScope = page.locator('.discovery-scope [aria-pressed=true]')
  const inactive = page.locator('.discovery-scope [aria-pressed=false]')
  const controlStyle = link => link.evaluate(el => {
    const { translate, boxShadow, transitionDuration, backgroundColor } = getComputedStyle(el)
    return { translate, boxShadow, transitionDuration, backgroundColor }
  })
  await selectedScope.hover()
  check('a2-selected-scope-stable', await navColor(selectedScope) === 'rgb(17, 17, 17)'
    && (await controlStyle(selectedScope)).boxShadow.includes('rgb(78, 205, 196)'))
  await inactive.hover()
  check('a2-reduced-motion', (await controlStyle(inactive)).translate === 'none'
    && (await controlStyle(inactive)).transitionDuration === '0s')
  await searchButton.hover()
  check('a2-search-hover', await navColor(searchButton) === 'rgb(78, 205, 196)')
  await page.locator('#discovery-query').focus()
  check('a2-focus-ring', await page.locator('.discovery-search').evaluate(el => getComputedStyle(el).outlineStyle === 'solid' && parseFloat(getComputedStyle(el).outlineOffset)<0))
  await page.keyboard.press('Tab')
  check('a2-keyboard-search', await searchButton.evaluate(el => el.matches(':focus-visible')))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const waitMotion = async el => el.evaluate(async node => {
    node.getBoundingClientRect()
    await Promise.all(node.getAnimations().map(animation => animation.finished))
    return getComputedStyle(node).translate
  })
  await inactive.hover()
  check('a2-inactive-lifts', await waitMotion(inactive) === '-1px -1px')
  await cover.hover()
  await waitMotion(cover.locator('img'))
  check('c1-cover-feedback', await cover.evaluate(el => getComputedStyle(el.querySelector('.discovery-poster')).boxShadow.includes('78, 205, 196')
    && getComputedStyle(el.querySelector('img')).transform !== 'none'))
  await pickTool.hover()
  check('a2-picker-lifts', await waitMotion(pickTool) === '-2px -2px')
  await page.mouse.down()
  check('a2-picker-presses', await waitMotion(pickTool) === '1px 1px')
  await page.mouse.move(1, 1)
  await page.mouse.up()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [1440, 1001, 801, 800, 768, 701, 700, 621, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await current.hover()
    await page.locator('.discovery-card').first().waitFor()
    check('c1-poster-layout-' + width, await cards.evaluateAll(nodes => {
      const first = nodes[0].getBoundingClientRect()
      const actions = nodes[0].querySelector('.discovery-card-bottom').getBoundingClientRect()
      const titleTop = nodes[0].querySelector('h3').getBoundingClientRect().top
      return nodes.every(n => {
        const poster = n.querySelector('.discovery-cover-link').getBoundingClientRect()
        const score = n.querySelector('.catalog-score').getBoundingClientRect()
        const bar = n.querySelector('.discovery-card-bottom').getBoundingClientRect()
        return Math.abs(poster.height - poster.width * 1.5) < 1 && score.top > poster.top && score.top - poster.top < 12
          && score.right < poster.right && poster.right - score.right < 12 && score.left >= poster.left
          && (poster.top > first.top + 1 || (Math.abs(bar.top - actions.top) < 1
            && Math.abs(n.querySelector('h3').getBoundingClientRect().top - titleTop) < 1))
      })
    }))
    check('b1-toolbar-' + width, await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      const first = rect('.discovery-card')
      return first.top < (innerWidth <= 620 ? 550 : innerWidth <= 900 ? 460 : 320)
        && rect('.discovery-sort').right <= innerWidth && rect('.catalog-count').right <= rect('.catalog-actions').left
    }))
    if ([1440, 801, 621, 390, 320].includes(width)) await page.screenshot({
      path: fileURLToPath(new URL(`directory-${width}.png`, output)), clip: { x: 0, y: 0, width, height: width <= 620 ? 565 : 420 }
    })
    check('plus-directory-' + width, await navColor(current) === 'rgb(255, 253, 250)'
      && await navigation.getByRole('link').count() === 5 && await pickTool.isVisible()
      && await page.evaluate(() => {
        const box = sel => document.querySelector(sel).getBoundingClientRect()
        const nav = box('.public-site-nav'), search = box('.discovery-search'), pick = box('.public-pick-tool')
        return document.documentElement.scrollWidth <= innerWidth && pick.right <= innerWidth
          && Math.abs(box('.discovery-tabs button').bottom
            - (innerWidth <= 620 ? box('.discovery-filter-top').top + box('.discovery-filter-top').height / 2
              : box('.discovery-filter-top').bottom) + 2) < 1
          && search.height === 48 && pick.height === 48
          && (innerWidth <= 800 || Math.abs(pick.top - search.top) < 1)
          && (innerWidth > 800 ? pick.left >= search.right : pick.bottom <= search.top)
          && parseFloat(getComputedStyle(document.querySelector('.discovery-filter-top')).scrollMarginTop) >= nav.height
      }))
  }
  const journalLink = navigation.locator('a[href="/dashboard"]')
  const seasonsLink = navigation.locator('a[href="/season"]')
  await journalLink.hover()
  check('plus-journal-stays-pink', await navColor(journalLink) === 'rgb(255, 143, 171)')
  await seasonsLink.hover()
  check('plus-inactive-hover-mint', await navColor(seasonsLink) === 'rgb(228, 243, 236)')
  const rules = page.getByRole('button', { name: '来源与规则', exact: true })
  const beforeRules = await rules.boundingBox()
  await rules.click()
  check('b1-rules-open-in-place', (await rules.boundingBox()).y === beforeRules.y
    && await page.locator('.discovery-policy .workspace-disclosure-body').isVisible())
  await rules.click()
  const directoryQuery = page.locator('#discovery-query')
  await directoryQuery.focus()
  await directoryQuery.dispatchEvent('compositionstart')
  await directoryQuery.fill('xing')
  await page.waitForTimeout(550)
  check('b1-no-intermediate-query', !new URL(page.url()).search)
  await directoryQuery.fill('星轨')
  await directoryQuery.dispatchEvent('compositionend')
  await page.waitForURL(url => url.searchParams.get('q') === '星轨')
  check('b1-search-keeps-focus', await directoryQuery.evaluate(n => n === document.activeElement))
  await directoryQuery.press('Enter')
  await page.locator('.discovery-result-bar:focus').waitFor()
  await page.locator('.discovery-sort select').selectOption('newest')
  await page.waitForURL(url => url.searchParams.get('sort') === 'newest')
  check('b1-narrow-query-actions', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && new URLSearchParams(location.search).get('q') === '星轨'))
  await page.locator('.discovery-card').first().waitFor()
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  check('b1-320-single-action-row', await page.locator('.catalog-actions').evaluate(n => n.offsetHeight <= 44))
  await page.screenshot({ path: fileURLToPath(new URL('query-320.png', output)), clip: { x: 0, y: 0, width: 320, height: 560 } })
  await directoryQuery.fill('列车')
  await page.locator('.discovery-tabs').getByText('日常', { exact: true }).click()
  await page.waitForURL(url => url.searchParams.get('tag') === '日常')
  check('b1-quick-filter-keeps-pending-search', new URL(page.url()).searchParams.get('q') === '列车')
  await page.locator('.discovery-back-filters').click()
  const ordered=panel=>panel.locator('footer').evaluate(el=>{
    const [reset,apply,cancel]=el.querySelectorAll('button')
    return reset.type==='button'&&apply.type==='submit'&&cancel.textContent==='取消'&&cancel.getBoundingClientRect().left>apply.getBoundingClientRect().left
  })
  const filterPanel = page.locator('#discovery-filters')
  const toggleFilters = page.locator('.discovery-filter-toggle')
  const countQueries = () => calls.filter(c => c.path === 'discovery/').length
  const applyButton = filterPanel.locator('button[type=submit]')
  const yearField = filterPanel.getByLabel('放送年份')
  check('b1-back-to-filter', await filterPanel.evaluate(n => n.matches(':modal') && n.contains(document.activeElement)))
  await page.locator('.discovery-card').first().waitFor()
  const beforeFilters = countQueries()
  await yearField.fill('2026')
  await filterPanel.getByLabel('放送季度').selectOption('4')
  await filterPanel.getByLabel('作品类型').selectOption('TV')
  await filterPanel.locator('#discovery-topic').click()
  await page.keyboard.press('Escape')
  check('b2-escape-closes-menu-first', await filterPanel.isVisible() && !await filterPanel.locator('[role=listbox]').count())
  for (const [width, height] of [[320, 568], [390, 844], [700, 480], [701, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(phone => document.querySelector('#discovery-filters').matches(':modal') === phone, width <= 700)
    check('h3-directory-order-'+width,await ordered(filterPanel))
    check('b2-panel-' + width, await filterPanel.evaluate(n => {
      const box = n.getBoundingClientRect(), submit = n.querySelector('button[type=submit]').getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && n.scrollWidth <= n.clientWidth
        && (!n.matches(':modal') || (submit.bottom <= innerHeight && submit.top > 0))
    }) && await yearField.inputValue() === '2026')
    if (width === 1440) await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}))
    await page.screenshot({ path: fileURLToPath(new URL('filters-' + width + '.png', output)) })
  }
  check('b2-draft-no-requests', countQueries() === beforeFilters && !new URL(page.url()).searchParams.has('year'))
  await applyButton.click()
  await page.waitForURL(url => url.searchParams.get('year') === '2026')
  await page.locator('.discovery-card').first().waitFor()
  check('b2-one-apply', countQueries() === beforeFilters + 1 && await page.locator('.catalog-chips button').count() === 4)
  await toggleFilters.click()
  await filterPanel.getByText('重置条件').click()
  check('b2-reset-draft-only', await yearField.inputValue() === '' && countQueries() === beforeFilters + 1)
  await page.keyboard.press('Escape')
  check('b2-escape-restores-focus', await toggleFilters.evaluate(n => n === document.activeElement))
  await toggleFilters.click()
  await applyButton.click()
  await page.waitForFunction(() => Math.abs(document.querySelector('.discovery-result-bar').getBoundingClientRect().top
    - document.querySelector('.public-site-nav').getBoundingClientRect().height - 16) < 3)
  check('b2-unchanged-applies-after-collapse', countQueries() === beforeFilters + 1)
  await page.getByRole('button', { name: '移除2026 年' }).click()
  await page.waitForURL(url => !url.searchParams.has('year'))
  check('b2-remove-one', new URL(page.url()).searchParams.get('quarter') === '4')
  await page.goBack()
  await page.getByRole('button', { name: '移除2026 年' }).waitFor()
  await page.setViewportSize({width:320,height:900})
  await toggleFilters.click()
  await yearField.fill('23')
  await applyButton.click()
  check('b2-invalid-year', await yearField.evaluate(n => !n.validity.valid) && await filterPanel.isVisible())
  await filterPanel.getByText('取消').click()
  check('b2-cancel-retains-query', new URL(page.url()).searchParams.get('year') === '2026')
  await page.locator('.catalog-actions').getByText('恢复默认').click()
  await page.waitForURL(origin + '/discover')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await toggleFilters.click()
  await filterPanel.locator('#discovery-topic').click()
  await filterPanel.getByRole('option', { name: '音乐' }).click()
  const votes = filterPanel.getByLabel('评分人数')
  await votes.selectOption('200')
  await filterPanel.getByLabel('放送状态').selectOption('upcoming')
  check('b2-upcoming-no-votes', await votes.isDisabled() && await votes.inputValue() === '0')
  await filterPanel.getByLabel('放送状态').selectOption('released')
  check('b2-restore-votes', await votes.inputValue() === '200')
  await filterPanel.getByLabel('放送状态').selectOption('upcoming')
  await applyButton.click()
  await page.waitForURL(url => url.searchParams.get('release') === 'upcoming')
  await filterPanel.waitFor({ state: 'hidden' })
  const applied = new URL(page.url()).searchParams
  check('b2-sheet-apply', applied.get('tag') === '音乐' && applied.get('sort') === 'newest'
    && !applied.has('min_votes') && await page.locator('.catalog-chips button').count() === 2)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(origin + '/discover?release=upcoming')
  check('b1-upcoming-default', await page.locator('.discovery-sort select').inputValue() === 'newest')
  await page.evaluate(() => window.scrollTo(0, 0))
  await pickTool.click()
  await page.locator('.quick-pick-page').waitFor()
  check('plus-picker-under-directory', await current.getAttribute('href') === '/discover')
  const picker=page.locator('.quick-pick-page')
  const pickReads=()=>calls.filter(c=>['quick-pick/v2/','quick-pick/v2/mine/'].includes(c.path))
  await picker.getByText('日常',{exact:true}).waitFor()
  const pickSize=page.viewportSize()
  for(const width of [1440,801,768,541,390,320]){
    await page.setViewportSize({width,height:840})
    check('g1-fit-'+width, await picker.evaluate(el=>document.documentElement.scrollWidth<=innerWidth &&
      [...el.querySelectorAll('.pick-heading,.pick-topics,.pick-controls')].every(row=>row.scrollWidth<=row.clientWidth+1)))
    if([1440,390,320].includes(width))await page.screenshot({path:fileURLToPath(new URL('picker-'+width+'.png',output))})
  }
  await picker.getByText('我的想看',{exact:true}).click()
  await picker.getByText('继续挑公共作品').click()
  await picker.getByText(/选片规则/).click()
  check('g1-rules',await picker.locator('.pick-rules').isVisible())
  await picker.getByText(/选片规则/).click()
  await picker.getByText('治愈',{exact:true}).click()
  await picker.locator('#pick-topic').click()
  await picker.getByLabel('搜索题材',{exact:true}).fill('音乐')
  await picker.getByRole('option',{name:'音乐'}).click()
  await picker.getByLabel('作品形式').selectOption('TV')
  check('g2-no-implicit-read',!pickReads().length)
  check('g3-backs',await picker.locator('.pick-backs button').count()===3)
  pickDelay=new Promise(resolve=>{resumePick=resolve})
  await page.emulateMedia({reducedMotion:'no-preference'})
  await picker.locator('.pick-backs button').nth(1).press('Enter')
  await picker.locator('.pick-backs[aria-busy=true]').waitFor()
  check('g3-loading',await picker.locator('.pick-backs button:disabled').count()===3 && !await picker.locator('.pick-card').count())
  resumePick()
  await page.waitForFunction(()=>document.querySelector('.pick-card')?.style.transform.includes('rotateY'))
  await page.waitForFunction(()=>[...document.querySelectorAll('.pick-card')].every(el=>!el.style.transform))
  await page.emulateMedia({reducedMotion:'reduce'})
  check('g3-reveal',await picker.locator('.pick-art:visible').count()===0)
  check('g4-public',await picker.locator('.catalog-score').count()===3 &&
    (await picker.locator('.pick-card').first().innerText()).includes('2025-04-03') &&
    await picker.locator('.pick-original').first().innerText()==='海辺の郵便局')
  for(const width of [1440,1024,761,760,390,320]){
    await page.setViewportSize({width,height:840})
    check('g4-layout-'+width, await picker.locator('.pick-card').evaluateAll(cards=>
      document.documentElement.scrollWidth<=innerWidth && cards.length===3 && cards.every(el=>el.scrollWidth<=el.clientWidth+1)
      && (innerWidth<=760 ? cards[1].getBoundingClientRect().top>cards[0].getBoundingClientRect().bottom : cards[0].getBoundingClientRect().height<660)))
    if([1440,390,320].includes(width))await picker.locator('.pick-cards').screenshot({path:fileURLToPath(new URL('cards-'+width+'.png',output))})
  }
  await picker.locator('.pick-card').first().waitFor()
  check('g2-applied',pickReads().length===1 && new URLSearchParams(pickReads()[0].query).get('tag')==='音乐')
  await picker.getByText('恢复默认').click()
  check('g2-draft',await picker.getByText('换一组').isDisabled() && await picker.locator('.pick-card').count()===3)
  await picker.getByText('撤销修改').click()
  check('g2-undo',await picker.getByText('换一组').isEnabled() && await picker.getByLabel('作品形式').inputValue()==='TV' && pickReads().length===1)
  const pickAction=name=>picker.locator('.pick-turn').getByRole('button',{name,exact:true})
  const verdict=picker.locator('.pick-verdict')
  await page.emulateMedia({reducedMotion:'no-preference'})
  await pickAction('帮我定一部').click()
  const firstWinner=await verdict.innerText()
  await picker.locator('.pick-stamp').waitFor()
  await pickAction('重新决定').click()
  const secondWinner=await verdict.innerText()
  check('g6-local',firstWinner!==secondWinner && pickReads().length===1 && await picker.locator('.pick-stamp').count()===1)
  await page.emulateMedia({reducedMotion:'reduce'})
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:820})
    check('g7-verdict-'+width,await picker.locator('.pick-turn').evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth))
    await picker.locator('section[aria-labelledby=pick-result-title]').screenshot({path:fileURLToPath(new URL('winner-'+width+'.png',output))})
  }
  await pickAction('返回候选').click()
  await pickAction('换一组').click()
  await pickAction('就看这部').waitFor()
  check('g5-last',await picker.locator('.pick-card').count()===1 && pickReads().at(-1).query.includes('cursor=more'))
  await pickAction('就看这部').click()
  check('g6-single',!await pickAction('重新决定').count() && await verdict.isVisible())
  await pickAction('返回候选').click()
  await pickAction('← 上一组').click()
  await pickAction('下一组').waitFor()
  check('g5-rewind',pickReads().at(-1).query.includes('cursor=fixture') && await picker.locator('.pick-card').count()===3)
  await pickAction('帮我定一部').click()
  const beforeDetails=await verdict.innerText()
  await picker.locator('.pick-card h3 a').first().click()
  await page.waitForURL('**/discover/81')
  await page.goBack()
  await picker.locator('.pick-card h3 a:focus').waitFor()
  check('g6-restored',await verdict.innerText()===beforeDetails)
  await pickAction('返回候选').click()
  check('g5-return',await pickAction('下一组').isEnabled() && !page.url().includes('cursor'))
  pickConflict=true
  await pickAction('下一组').click()
  await picker.getByText('按当前条件重新选片').waitFor()
  check('g7-conflict',!await picker.locator('.pick-card').count())
  pickConflict=false
  await picker.getByText('按当前条件重新选片').click()
  await pickAction('换一组').waitFor()
  check('g7-restart',!pickReads().at(-1).query.includes('cursor') && await pickAction('← 上一组').isDisabled())
  const pins=picker.locator('.pick-pin')
  const readsBeforePins=pickReads().length
  for(const pin of await pins.all())await pin.click()
  await pickAction('取消全部保留').click()
  await pins.last().click()
  await picker.getByLabel('只从保留中选').check()
  await pickAction('就看保留这部').click()
  check('g8-scope',await picker.locator('[data-slot="3"] .pick-stamp').count()===1 && pickReads().length===readsBeforePins)
  await pickAction('返回候选').click()
  check('g85-scope-restored',await picker.getByLabel('只从保留中选').isChecked())
  await pins.first().click()
  check('g85-reset',!await picker.getByLabel('只从保留中选').isChecked())
  await pickAction('帮我定一部').click()
  check('g85-default',(await verdict.innerText()).includes('本组全部 3 部')&&await picker.locator('[data-pinned=true]').count()===2)
  await pickAction('返回候选').click()
  await picker.getByLabel('只从保留中选').check()
  await pickAction('保留中选一部').click()
  const scopedFirst=await picker.locator('[data-winner=true]').getAttribute('data-slot')
  await pickAction('重新决定').click()
  const scopedSecond=await picker.locator('[data-winner=true]').getAttribute('data-slot')
  check('g85-scoped-reroll',[scopedFirst,scopedSecond].sort().join('')==='13'&&pickReads().length===readsBeforePins)
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:700})
    check('g85-verdict-'+width,await picker.locator('.pick-turn').evaluate(el=>el.scrollWidth<=el.clientWidth&&document.documentElement.scrollWidth<=innerWidth))
  }
  await pickAction('返回候选').click()
  await pins.first().click()
  const keptNode=await pins.last().elementHandle()
  swapFails=true
  await pickAction('查看最后 1 部').click()
  await pickAction('重试换组').waitFor()
  check('g86-error',await picker.locator('.pick-retry:focus').count()===1&&await keptNode.isVisible())
  swapFails=false
  pickDelay=new Promise(resolve=>{resumePick=resolve})
  await pickAction('重试换组').click()
  await picker.locator('.pick-cards[aria-busy=true]').waitFor()
  check('g83-loading',await picker.locator('.pick-slot[data-changing=true]>.pick-art:visible').count()===2 &&
    await keptNode.isVisible() && await pickAction('查看最后 1 部').isDisabled())
  resumePick()
  await pickAction('已到末组').waitFor()
  check('g86-retry-anchor',await picker.locator('#pick-result-title').evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().top>=80&&el.getBoundingClientRect().top<innerHeight/2))
  check('g8-partial',pickReads().at(-1).query.includes('keep=3') && await picker.locator('[data-slot="3"] .pick-pin[aria-pressed=true]').count()===1 && await pins.count()===2)
  check('g83-stable',await keptNode.isVisible() && await keptNode.evaluate(el=>!el.closest('.pick-card').style.transform))
  branchMode=true
  await picker.locator('.pick-end button').click()
  await pickAction('换一组').click()
  await pickAction('← 上一组').click()
  await pickAction('下一组').waitFor()
  await pins.first().click()
  await page.emulateMedia({reducedMotion:'no-preference'})
  await pickAction('从这组继续 · 换 2 部').click()
  await page.waitForFunction(()=>document.querySelector('[data-slot="2"] .pick-card')?.style.transform.includes('rotateY'))
  check('g83-motion',await picker.locator('[data-slot="1"] .pick-card').evaluate(card=>!card.style.transform))
  await page.emulateMedia({reducedMotion:'reduce'})
  await pickAction('已到末组').waitFor()
  await page.waitForFunction(()=>document.activeElement?.dataset.slot==='2'&&document.activeElement.getBoundingClientRect().top>=80&&document.activeElement.getBoundingClientRect().top<180)
  check('g86-mobile-anchor',await picker.locator('[data-slot="2"]:focus').count()===1)
  check('g84-branch',pickReads().at(-1).query.includes('progress=more')&&await picker.locator('.pick-card h3').last().innerText()==='候选8')
  await pickAction('← 上一组').click()
  await pickAction('下一组').waitFor()
  check('g84-preserve',await picker.locator('.pick-card h3').first().innerText()==='候选4')
  branchMode=false
  const guestPicks=pickReads().length
  await page.setViewportSize(pickSize)
  await page.mouse.move(0,0)
  check('a2-picker-action', await navColor(page.locator('.pick-primary')) === 'rgb(255, 230, 109)')
  await navigation.getByText('本季新番').click()
  await page.locator('.season-page').waitFor()
  check('plus-season', await current.getAttribute('href') === '/season')
  const seasonTab = page.locator('.season-tabs [aria-pressed=true]')
  await seasonTab.hover()
  check('a2-season-selected', await navColor(seasonTab) === 'rgb(17, 17, 17)'
    && (await controlStyle(seasonTab)).boxShadow.includes('rgb(78, 205, 196)'))
  await page.screenshot({ path: fileURLToPath(new URL('season-320.png', output)) })
  const heading = page.locator('.season-heading')
  const selectedVisible = () => heading.locator('[aria-current=page]').evaluate(el => {
    const style = getComputedStyle(el)
    return style.opacity === '1' && style.backgroundColor === 'rgb(17, 17, 17)' && style.color === 'rgb(255, 255, 255)'
  })
  const measureHeading = () => heading.evaluate(async node => {
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    return [...node.querySelectorAll('h1,.workspace-title a,.season-tabs > *')].map(el => {
      const {x,y,width,height} = el.getBoundingClientRect()
      return [x,y,width,height]
    })
  })
  await page.locator('.season-card').first().waitFor()
  for (const width of [1440, 768, 621, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 920 })
    await page.mouse.move(0,0)
    const before = await measureHeading()
    check('e1-heading-' + width, await selectedVisible() && before.length === 4 && before.every(([x,y,w,h]) => x>=0 && x+w<=width && w>0 && h>0)
      && before.slice(2).every(([, , ,h]) => h>=44))
    await heading.getByText('本周放送').click()
    await page.locator('.broadcast-page').waitFor()
    const after = await measureHeading()
    check('e1-steady-' + width, await selectedVisible() && JSON.stringify(before) === JSON.stringify(after)
      && await heading.locator('[aria-pressed=true]').innerText() === '本周放送'
      && await heading.locator('.workspace-title a').getAttribute('href') === '/discover?scope=all')
    await heading.getByText('本季选片').click()
    await page.locator('.season-card').first().waitFor()
    const returned=await measureHeading()
    const docWidth=await page.evaluate(() => document.documentElement.scrollWidth)
    if(process.env.HOME_QA_TRACE && (JSON.stringify(before)!==JSON.stringify(returned)||docWidth>width))
      console.log('f6-layout-diagnostic', {before,returned,docWidth,width})
    check('e1-return-' + width, JSON.stringify(before) === JSON.stringify(returned) && docWidth<=width)
    check('e2-first-card-' + width, await page.locator('.season-card').first().evaluate(el => el.getBoundingClientRect().top < 560))
    if ([390,1440].includes(width)) await page.screenshot({path:fileURLToPath(new URL('season-'+width+'.png',output))})
  }
  const seasonMore = page.locator('.season-more')
  const sheet = page.locator('#season-panel')
  const seasonLoads = () => calls.filter(c => c.path === 'season/').length
  const initialSeasonLoads = seasonLoads()
  await seasonMore.click()
  await sheet.locator('#season-topic').click()
  await sheet.getByPlaceholder('搜索题材').fill('音乐')
  await sheet.getByRole('option',{ name:'音乐' }).click()
  await page.setViewportSize({width:700,height:360})
  check('e2-landscape', await sheet.evaluate(el => el.matches(':modal') && el.getBoundingClientRect().bottom <= innerHeight + 1))
  await page.setViewportSize({width:701,height:800})
  await page.waitForFunction(() => document.querySelector('#season-panel')?.matches('[open]:not(:modal)'))
  check('h3-season-order',await ordered(sheet))
  check('e2-inline', (await sheet.locator('#season-topic').innerText()).includes('音乐'))
  await page.setViewportSize({width:320,height:920})
  await page.waitForFunction(() => document.querySelector('#season-panel')?.matches(':modal'))
  await sheet.getByLabel('作品类型').selectOption('WEB')
  check('e2-draft', await sheet.evaluate(el => el.matches(':modal')) && seasonLoads() === initialSeasonLoads)
  await page.keyboard.press('Escape')
  check('e2-cancel', await seasonMore.evaluate(el => el === document.activeElement))
  await seasonMore.click()
  await sheet.getByLabel('作品类型').selectOption('TV')
  await sheet.locator('button[type=submit]').click()
  await page.locator('.season-card').first().waitFor()
  check('e2-apply', new URL(page.url()).searchParams.get('type') === 'TV' && seasonLoads() === initialSeasonLoads + 1)
  await page.locator('.season-topics').getByText('日常').click()
  await page.locator('.season-card').first().waitFor()
  await page.locator('.season-quarters button').last().click()
  await page.getByLabel('下一季度').click()
  await page.locator('.season-card').first().waitFor()
  const selectedSeason = new URL(page.url()).searchParams
  check('e2-cross-year', selectedSeason.get('quarter') === '1' && selectedSeason.get('tag') === '日常' && selectedSeason.get('type') === 'TV')
  await page.locator('.season-checks button').click()
  check('e2-sources', await page.locator('.season-checks a').count() === 2)
  await page.getByLabel('私人观看范围').selectOption('plan')
  await page.locator('.season-empty a[href="/login"]').waitFor()
  check('e2-private', !calls.some(c => c.path === 'season/mine/'))
  await page.locator('.season-empty button').click()
  await page.locator('.season-card').first().waitFor()
  await navigation.getByText('榜单').click()
  await page.locator('.rankings-page').waitFor()
  check('plus-rankings', await current.getAttribute('href') === '/rankings')
  const rankingsTab = page.locator('.rankings-tabs [aria-pressed=true]')
  await rankingsTab.hover()
  check('a2-rankings-selected', await navColor(rankingsTab) === 'rgb(17, 17, 17)'
    && (await controlStyle(rankingsTab)).boxShadow.includes('rgb(78, 205, 196)'))
  const rankHead = page.locator('.rankings-heading')
  const rankButtons = rankHead.locator('.rankings-tabs button')
  const rankReady = () => page.locator('.rankings-page[data-ready=true] .ranking-row').first().waitFor()
  await rankReady()
  check('f1-directory', await rankHead.getByText('完整动画目录 ↗').getAttribute('href') === '/discover')
  for (const width of [1440, 1101, 1100, 801, 800, 768, 741, 740, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await page.mouse.move(0, 0)
    check('f1-layout-'+width, await rankHead.evaluate(head => {
      const [title, link, ...buttons] = [...head.querySelectorAll('h1,a,button')].map(el => el.getBoundingClientRect())
      const mid = rect => rect.top + rect.height / 2
      return title.height < 44 && Math.abs(mid(title)-mid(link)) < 1 && title.right < link.left
        && buttons.length === 4 && buttons.every(b => b.top === buttons[0].top && b.height === 44 && b.right <= innerWidth)
        && (innerWidth <= 740 ? buttons[0].top > link.bottom : Math.abs(mid(title)-mid(buttons[0])) < 1)
    }))
    check('f3-entries-'+width, await page.evaluate(()=>{
      const cards = [...document.querySelectorAll('.rank-feature')]
      const line = document.querySelector('.rank-line')
      const rect = node=>node.getBoundingClientRect()
      return cards.length===3 && cards.map(el=>el.dataset.rank).join()==='1,2,3'
        && line.dataset.rank==='4' && rect(line).top>rect(cards[2]).bottom
        && (innerWidth>800 ? rect(cards[0]).top===rect(cards[2]).top : rect(cards[1]).top>rect(cards[0]).bottom)
        && [...cards,line].every(el=>el.scrollWidth<=el.clientWidth+1 && rect(el).right<=innerWidth
          && el.querySelector('.ranking-cover').pathname===el.querySelector('h3 a').pathname
          && rect(el.querySelector('.ranking-actions')).bottom<=rect(el).bottom)
    }))
    check('f3-type-'+width, await page.evaluate(()=>['.season-topics button','.season-more','.rank-reset','.rankings-results-heading button'].every((selector,i)=>{
      const style=getComputedStyle(document.querySelector(selector))
      return style.fontSize===(i===3||i===2&&innerWidth<=620?'12px':'13px') && style.fontWeight==='800' && style.height==='44px'
    })))
    await page.screenshot({ path: fileURLToPath(new URL('rankings-'+width+'.png', output)) })
  }
  for (const selector of ['h3 a','.ranking-cover']) {
    const startLink=page.locator('.ranking-row').first().locator(selector)
    await startLink.focus()
    const startY=await page.evaluate(()=>scrollY)
    await startLink.press('Enter')
    await page.waitForURL('**/discover/81')
    await page.locator('.discovery-breadcrumb').waitFor()
    await page.goBack()
    await rankReady()
    await page.waitForFunction(sel=>document.activeElement.matches(sel),selector)
    check('f8-return-'+selector,await startLink.evaluate((a,y)=>a===document.activeElement && Math.abs(scrollY-y)<3,startY))
  }
  const message=page.locator('.rankings-message')
  await page.goto(origin+'/rankings?view=score&mine=plan&year=2025')
  await message.getByText('浏览公共榜单').click()
  await rankReady()
  check('f8-login-exit',page.url().endsWith('view=score&year=2025') && !await page.locator('.ranking-footprint').count())
  rankingMode='empty'
  await page.goto(origin+'/rankings?view=score&year=1200')
  await message.waitFor()
  check('f8-empty',await message.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth))
  rankingMode='ready'
  await message.getByRole('button',{name:'恢复默认',exact:true}).click()
  await rankReady()
  check('f8-empty-reset',page.url().endsWith('view=score'))
  await page.goto(origin+'/rankings?invalid=1')
  await message.waitFor()
  check('f8-invalid',await message.getAttribute('role')==='alert' && !await page.locator('.rankings-results-heading button').count())
  await rankButtons.first().click()
  await rankReady()
  check('f8-recovery',!page.url().includes('invalid') && await rankingsTab.innerText()==='口碑榜')
  const rankRequests = () => calls.filter(c => c.path === 'rankings/').length
  const beforeRepeat = rankRequests()
  await rankingsTab.click()
  await rankButtons.nth(1).press('Enter')
  await rankReady()
  check('f1-keyboard', rankRequests() === beforeRepeat+1 && page.url().includes('view=score')
    && await rankingsTab.evaluate(el => document.activeElement === el && scrollY === 0))
  await rankButtons.nth(2).click()
  await rankReady()
  check('f1-follow', page.url().includes('min_votes=0') && await rankingsTab.innerText() === '关注榜')
  await rankButtons.nth(3).click()
  check('f1-data', page.url().includes('view=data') && await rankingsTab.innerText() === '数据探索')
  await page.goBack()
  await rankReady()
  check('f1-back', await rankingsTab.innerText() === '关注榜')
  const controls = page.locator('.rank-filter')
  const rankPanel = controls.locator('dialog')
  const rankMore = controls.locator('.season-more')
  check('f2-follow', await controls.locator('[aria-label="评分人数"]').count() === 0)
  await controls.getByText('日常',{exact:true}).click()
  await rankReady()
  check('f2-tag', new URL(page.url()).searchParams.get('tag') === '日常')
  const beforeDraft = rankRequests()
  await rankMore.click()
  check('h3-rank-order',await ordered(rankPanel))
  check('f2-mobile', await rankPanel.evaluate(el=>el.matches(':modal')))
  await rankPanel.locator('select[aria-label="作品类型"]').selectOption('TV')
  await rankPanel.getByText('取消',{exact:true}).click()
  check('f2-cancel', await rankMore.evaluate(el=>document.activeElement===el) && beforeDraft===rankRequests())
  await rankMore.click()
  check('f2-discard', await rankPanel.locator('[aria-label="作品类型"]').inputValue()==='')
  await rankPanel.locator('input[inputmode=numeric]').fill('2025')
  await rankPanel.locator('[aria-label="首播季度"]').selectOption('4')
  await rankPanel.locator('[aria-label="作品类型"]').selectOption('WEB')
  await rankPanel.getByText('应用筛选').click()
  await rankReady()
  check('f2-apply', rankRequests()===beforeDraft+1 && ['year=2025','quarter=4','type=WEB'].every(v=>page.url().includes(v)))
  await controls.locator('.rank-tools [aria-label="首播年份"]').selectOption('')
  await rankReady()
  check('f2-clear-year', !page.url().includes('quarter=') && !page.url().includes('year='))
  await rankButtons.nth(1).click()
  await rankReady()
  check('f2-preserve', page.url().includes('type=WEB') && await controls.locator('.rank-tools [aria-label="评分人数"]').inputValue()==='100')
  await controls.locator('.rank-reset').click()
  await rankReady()
  check('f2-reset', new URL(page.url()).search==='?view=score')
  await page.locator('.rankings-source .workspace-disclosure-trigger').click()
  check('f2-source', (await page.locator('.rankings-source').innerText()).includes('公共名次'))
  await page.setViewportSize({width:1440,height:900})
  await rankMore.click()
  check('f2-inline', await rankPanel.evaluate(el=>el.open&&!el.matches(':modal')))
  await page.keyboard.press('Escape')
  await rankPanel.waitFor({state:'detached'})
  check('f4-single-page',await page.locator('.ranking-pagination').count()===0)
  rankingMode='paged'
  let resumeRank
  rankingDelay=new Promise(resolve=>{resumeRank=resolve})
  await page.goto(origin+'/rankings?tag=日常')
  const skeleton=page.locator('.rank-skeleton')
  await skeleton.waitFor()
  check('f4-loading', await skeleton.locator('.rank-feature').count()===3 &&
    await skeleton.locator('a,button').count()===0 && await skeleton.getAttribute('aria-hidden')==='true')
  const rankTops=async locator=>{
    const positions=[]
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:900})
      positions.push((await locator.boundingBox()).y)
    }
    return positions
  }
  const loadingTops=await rankTops(skeleton)
  resumeRank()
  await rankReady()
  const readyTops=await rankTops(page.locator('.ranking-list'))
  if(process.env.HOME_QA_TRACE)console.log({loadingTops,readyTops})
  check('f4-position', readyTops.every((top,i)=>Math.abs(top-loadingTops[i])<3))
  const pager=page.locator('.ranking-pagination')
  check('f4-merit', await page.locator('[data-board=merit] .rank-rating').first().evaluate(el=>el.innerText.includes('9.1') && el.innerText.includes('1,200')))
  await page.setViewportSize({width:320,height:840})
  check('f4-pages-fit',await pager.evaluate(el=>el.scrollWidth<=el.clientWidth && el.children[0].offsetTop===el.lastElementChild.offsetTop))
  rankingDelay=new Promise(resolve=>{resumeRank=resolve})
  await pager.getByRole('button',{name:'第 3 页'}).press('Enter')
  await skeleton.waitFor()
  check('f4-loading-anchor', (await skeleton.boundingBox()).y < 320)
  check('f4-paging', await skeleton.locator('.rank-feature').count()===0 && await page.locator('.ranking-row').count()===0)
  resumeRank()
  await rankReady()
  await page.locator('.rankings-results-heading:focus').waitFor()
  const rankParams=new URL(page.url()).searchParams
  check('f4-page3',await page.locator('.ranking-ordinal').first().innerText()==='41' &&
    await pager.locator('[aria-current=page]').innerText()==='3' && rankParams.get('context')==='fixture' && rankParams.get('tag')==='日常')
  await rankButtons.nth(1).click()
  await rankReady()
  check('f4-score',await page.locator('[data-board=score] .rank-rating').first().evaluate(el=>el.innerText.includes('9.5')))
  await rankButtons.nth(2).click()
  await rankReady()
  check('f7-guest',await page.locator('.ranking-footprint').count()===0 && await page.locator('.ranking-share').isVisible())
  check('f4-follow',await page.locator('[data-board=follow]').first().evaluate(el=>el.firstElementChild.innerText.includes('12,345') && el.lastElementChild.innerText.includes('9.1')))
  rankingMode='ready'
  rankingDelay=null
  const overviewReads=()=>calls.filter(c=>c.path==='rankings/overview/').length
  const beforeOverview=overviewReads()
  rankingDelay=new Promise(resolve=>{resumeRank=resolve})
  await rankButtons.nth(3).click()
  const overviewSkeleton=page.locator('.overview-placeholder')
  await overviewSkeleton.waitFor()
  const overviewTops=await rankTops(overviewSkeleton.locator('.ranking-sample'))
  resumeRank()
  rankingDelay=null
  const summaryStrip=page.locator('.rankings-page[data-ready=true] .ranking-sample')
  await summaryStrip.waitFor()
  const summaryTops=await rankTops(summaryStrip)
  if(process.env.HOME_QA_TRACE)console.log({overviewTops,summaryTops})
  check('f5-position',summaryTops.every((top,i)=>Math.abs(top-overviewTops[i])<3))
  check('f5-sample',(await summaryStrip.locator('b').allTextContents()).join()==='10,7,3')
  check('f5-representatives',await page.locator('.ranking-mini-row').count()===4)
  for(const width of [1440,960,851,850,620,390,320]){
    await page.setViewportSize({width,height:900})
    check('f5-layout-'+width,await summaryStrip.evaluate(strip=>{
      const chart=document.querySelector('.workspace-chart').getBoundingClientRect()
      const reps=document.querySelector('.ranking-representatives').getBoundingClientRect()
      return document.documentElement.scrollWidth<=innerWidth && strip.firstElementChild.offsetTop===strip.lastElementChild.offsetTop
        && (innerWidth>850?chart.right<reps.left:chart.bottom<reps.top)
    }))
    await page.screenshot({path:fileURLToPath(new URL('overview-'+width+'.png',output)),fullPage:true})
  }
  const coverage=page.getByRole('button',{name:'覆盖详情'})
  await coverage.click()
  check('f5-coverage',(await page.locator('.workspace-data-modes').innerText()).includes('评分资料缺失 1 部'))
  await coverage.click()
  for(const tab of ['题材','年份','人数','评分'])await page.locator('.workspace-chart-tabs').getByText(tab,{exact:true}).click()
  await page.locator('.workspace-data-modes').getByText('数据概览').click()
  check('f5-single-read',overviewReads()===beforeOverview+1)
  await page.locator('.rank-tools [aria-label="统计样本"]').selectOption('eligible')
  await summaryStrip.getByText(/达标样本/).waitFor()
  check('f5-eligible',(await summaryStrip.locator('b').allTextContents()).join()==='4,4,0')
  rankingMode='no-rep'
  await page.goto(origin+'/rankings?view=data')
  await page.locator('.ranking-representatives .workspace-overview-empty').waitFor()
  check('f5-no-rep',await page.locator('.workspace-score-chart').count()===1)
  rankingMode='empty'
  await page.goto(origin+'/rankings?view=data&year=1200')
  await summaryStrip.waitFor()
  check('f5-empty',await page.locator('.workspace-chart').count()===0 && (await summaryStrip.locator('b').allTextContents()).join()==='0,0,0')
  rankingMode='ready'
  await page.getByText('恢复默认条件',{exact:true}).click()
  await page.locator('.ranking-mini-row').first().waitFor()
  check('f5-reset',!page.url().includes('year=') && page.url().includes('view=data'))
  const chartBox=page.locator('.workspace-chart')
  const dimension=name=>chartBox.locator('.workspace-chart-tabs').getByText(name,{exact:true}).click()
  const chartRow=id=>chartBox.locator('[data-chart-key="'+id+'"]')
  const fromChart=async (id,query,count)=>{
    const row=chartRow(id)
    await row.scrollIntoViewIfNeeded()
    const before=await page.evaluate(()=>scrollY)
    await row.press('Enter')
    await rankReady()
    check('f6-drill-'+id,await page.locator('.ranking-row').count()===count &&
      Object.entries(query).every(([k,v])=>new URL(page.url()).searchParams.get(k)===v))
    await page.locator('.chart-return').click()
    await chartBox.locator('[data-chart-key="'+id+'"]:focus').waitFor()
    check('f6-back-'+id,Math.abs(before-await page.evaluate(()=>scrollY))<4)
  }
  await page.setViewportSize({width:320,height:900})
  check('f6-score',await chartRow('score-8-9').getByText('70.0%').isVisible() &&
    await chartBox.locator('[data-other]').count()===3 && await chartRow('score-0-1').count()===0)
  await fromChart('score-8-9',{score_band:'8-9'},7)
  await dimension('题材')
  await chartBox.locator('.distribution-toggle').click()
  check('f6-overlap',await chartRow('topic-音乐').getByText('20.0%').isVisible())
  await fromChart('topic-音乐',{tag:'音乐'},2)
  await dimension('年份')
  await fromChart('year-2025',{year:'2025'},10)
  await dimension('人数')
  check('f6-votes',await chartBox.locator('.workspace-data-bars button').count()===0 &&
    await chartBox.locator('.distribution-open').count()===0 &&
    await chartBox.locator('.workspace-data-bars').getByText('100%').isVisible())
  for(const width of [320,390,851,1440]){
    await page.setViewportSize({width,height:900})
    for(const name of ['评分','题材','年份','人数']){
      await dimension(name)
      check('f6-fit-'+name+width,await chartBox.evaluate(el=>{
        const rows=[...el.querySelectorAll('.distribution-row')]
        const right=node=>node.getBoundingClientRect().right
        return el.scrollWidth<=el.clientWidth && rows.every(row=>row.scrollWidth<=row.clientWidth+1 &&
          Math.abs(right(row.querySelector('b'))-right(rows[0].querySelector('b')))<1)
      }))
    }
  }
  await page.goto(origin+'/season?view=week&date=2026-12-31&span=week&type=TV')
  const dates = page.locator('.broadcast-week button')
  const scheduleReady = () => page.locator('.airing-result-heading').waitFor()
  await scheduleReady()
  for (const width of [1440,1051,1024,768,620,390,320]) {
    await page.setViewportSize({width,height:900})
    check('e5-week-'+width,await dates.evaluateAll(nodes=>nodes.length===7 &&
      nodes.every(n=>n.offsetHeight>=44 && n.scrollWidth<=n.clientWidth+1) && document.documentElement.scrollWidth<=innerWidth))
    if ([1440,390,320].includes(width)) await page.screenshot({path:fileURLToPath(new URL('dates-'+width+'.png',output))})
  }
  check('e5-new-year',(await dates.last().getAttribute('aria-label')).includes('2027-01-03'))
  const scheduleCalls = () => calls.filter(c=>c.path==='airing/').length
  const initialCalls = scheduleCalls()
  await dates.nth(4).click()
  await page.locator('.airing-day:focus').waitFor()
  check('e5-local',scheduleCalls()===initialCalls && new URL(page.url()).searchParams.get('span')==='week')
  check('e5-quarter',(await page.locator('.airing-season-link').getAttribute('href')).includes('year=2027&quarter=1'))
  await dates.nth(5).click()
  await page.waitForURL(u=>u.searchParams.get('date')==='2027-01-02')
  await scheduleReady()
  check('e5-day',new URL(page.url()).searchParams.get('type')==='TV' && await page.locator('.airing-workspace').getAttribute('data-span')==='day')
  await page.getByLabel('日程时区').selectOption('Asia/Tokyo')
  await scheduleReady()
  await page.getByRole('button',{name:'按周',exact:true}).click()
  await scheduleReady()
  await page.getByLabel('下一段日程').click()
  await page.waitForURL(u=>u.searchParams.get('date')==='2027-01-09')
  await scheduleReady()
  check('e5-zone',new URL(page.url()).searchParams.get('tz')==='Asia/Tokyo')
  broadcastMode='stale'
  await page.locator('.broadcast-now').click()
  await page.locator('.broadcast-dates [role=status]').waitFor()
  check('e5-stale',await page.locator('.airing-row:focus').count()===0 && await dates.count()===7)
  check('e6-stale',await page.locator('.timeline-now').count()===0 && await page.locator('.state-reference').count()===3)
  broadcastMode='timeline'
  const agenda=await context.newPage()
  await agenda.clock.setFixedTime(new Date('2026-12-15T20:15:00+08:00'))
  scheduleDelay=new Promise(resolve=>{releaseSchedule=resolve})
  await agenda.goto(origin+'/season?view=week&span=day&date=2026-12-15',{waitUntil:'domcontentloaded'})
  await agenda.locator('.timeline-loading').waitFor()
  check('h2-skeleton',await agenda.locator('.timeline-loading .airing-row').count()===4)
  releaseSchedule()
  const next=agenda.locator('.airing-row[data-next]')
  await next.waitFor()
  const beforeFocus=airingCount()
  await wake(agenda)
  await agenda.waitForTimeout(160)
  check('h1-week-focus',airingCount()===beforeFocus&&await next.isVisible())
  scheduleDelay=new Promise(resolve=>{releaseSchedule=resolve})
  await agenda.clock.setFixedTime(new Date('2026-12-15T20:26:00+08:00'))
  await wake(agenda)
  await agenda.getByText('校对中…',{exact:true}).waitFor()
  await next.evaluate(el=>el.scrollIntoView({block:'center'}))
  const readingY=await agenda.evaluate(()=>window.scrollY)
  check('h1-quiet',await next.isVisible()&&!await agenda.locator('.timeline-loading').count())
  releaseSchedule()
  await agenda.getByText('刷新日程',{exact:true}).waitFor()
  check('h1-dedupe',airingCount()===beforeFocus+1&&Math.abs(await agenda.evaluate(()=>window.scrollY)-readingY)<3)
  check('e6-marker',await agenda.locator('.timeline-now + .airing-row[data-next]').count()===1 &&
    (await next.innerText()).includes('21:00') && await agenda.locator('.state-elapsed').count()===1)
  await agenda.locator('.broadcast-now').click()
  await agenda.locator('.airing-row[data-next]:focus').waitFor()
  for (const width of [1440,1051,801,768,390,320]) {
    await agenda.setViewportSize({width,height:900})
    await agenda.locator('.broadcast-timeline').evaluate(el=>el.scrollIntoView({block:'center'}))
    check('e6-fit-'+width,await agenda.locator('.airing-row').evaluateAll(nodes=>
      document.documentElement.scrollWidth<=innerWidth && nodes.every(n=>n.scrollWidth<=n.clientWidth)))
    if ([1440,390,320].includes(width)) await agenda.screenshot({path:fileURLToPath(new URL('timeline-'+width+'.png',output))})
  }
  await next.locator('.workspace-disclosure-trigger').click()
  check('e6-source',(await next.locator('.workspace-disclosure-body').innerText()).includes('TOKYO MX'))
  await agenda.clock.setFixedTime(new Date('2026-12-15T21:05:00+08:00'))
  await agenda.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await agenda.locator('.airing-row[data-next] .airing-clock strong').getByText('22:00').waitFor()
  check('e6-advance',await agenda.locator('.state-elapsed').count()===2)
  broadcastMode='error'
  await agenda.clock.setFixedTime(new Date('2026-12-15T21:16:00+08:00'))
  await wake(agenda)
  await agenda.getByText('校对失败，保留上次日程').waitFor()
  check('h1-reuse-on-outage',await agenda.locator('.airing-row').count()===3)
  broadcastMode='empty'
  await agenda.clock.setFixedTime(new Date('2026-12-15T21:27:00+08:00'))
  await wake(agenda)
  await agenda.getByText('查看更新 ↻').waitFor()
  check('h1-defer-reorder',await agenda.locator('.airing-row').count()===3)
  await agenda.getByText('查看更新 ↻').click()
  check('h1-accept-update',!await agenda.locator('.airing-row').count())
  // Playwright's clock also affects later pages in the same browser context.
  await agenda.clock.setFixedTime(new Date())
  await agenda.close()
  broadcastMode='fresh'
  for (const [path, section] of [['/season?view=week', '/season'], ['/rankings?view=data', '/rankings'], ['/discover/71', '/discover']]) {
    await page.goto(origin + path)
    await page.locator('#public-content main:not(.workspace-route-loading)').first().waitFor()
    check('plus-subview-' + path, await current.getAttribute('href') === section
      && await page.getByRole('navigation', { name: '动画探索入口' }).count() === 0)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(origin + '/')

  for (const width of [1440, 1024, 768, 760, 701, 700, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    check(`home-no-horizontal-overflow-${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    check('credit-and-pick-' + width, await page.evaluate(() => {
      const title = document.querySelector('#home-explore-title')
      const pick = document.querySelector('#explore a[href="/pick"]').getBoundingClientRect()
      const rect = title.getBoundingClientRect()
      return document.body.innerText.split('X：@yng_hoti').length === 2 && !document.querySelector('.public-home-credit')
        && Math.abs(parseFloat(getComputedStyle(title, '::after').width) - rect.width) < 1
        && pick.left > rect.right && Math.abs(pick.right - title.parentElement.getBoundingClientRect().right) < 1
        && pick.top <= rect.top && pick.bottom >= rect.bottom
    }))
    check(`home-title-clears-illustration-${width}`, await page.locator('.public-home-hero').evaluate(hero => {
      const art = hero.querySelector('.public-home-character').getBoundingClientRect()
      const lines = hero.querySelectorAll('h1 > span')
      return lines.length === 3 && [...lines].every(line => {
        const rect = line.getBoundingClientRect()
        return rect.left >= hero.getBoundingClientRect().left && rect.right <= art.left
      })
    }))
    check(`home-search-fits-cover-${width}`, await page.locator('.public-home-hero-copy .public-home-search').evaluate(form => {
      const box = form.getBoundingClientRect()
      const art = document.querySelector('.public-home-character').getBoundingClientRect()
      return box.bottom < document.querySelector('.public-home-personal').getBoundingClientRect().top
        && (box.right <= art.left + 1 || box.top >= art.bottom - 1)
        && form.querySelector('input').getBoundingClientRect().width >= 100
    }))
    check(`ticket-actions-fit-${width}`, await ticket.evaluate(node => {
      const box = node.getBoundingClientRect()
      return [...node.querySelectorAll('a')].every(link => {
        const rect = link.getBoundingClientRect()
        return rect.left >= box.left && rect.right <= box.right && rect.height >= 44
      })
    }))
    await page.screenshot({ path: fileURLToPath(new URL(`opening-${width}.png`, output)) })
    await page.locator('.public-home-opening').screenshot({ path: fileURLToPath(new URL(`cover-${width}.png`, output)) })
    await page.screenshot({ path: fileURLToPath(new URL(`home-${width}.png`, output)), fullPage: true })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('link', { name: '翻看站长的手账', exact: true }).click()
  await page.waitForURL(origin + '/showcase')
  await page.locator('.memphis-anime-list').waitFor()
  await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).first().waitFor()
  check('showcase-migration-retains-real-public-records', await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).count() > 0)
  await page.locator('.memphis-anime-list').getByRole('button', { name: /详情$/ }).first().click()
  await page.locator('#detailModal').waitFor()
  await page.locator('#detailModal').getByRole('button', { name: /个人评价/ }).click()
  check('showcase-detail-retains-public-review', await page.locator('#detailModal').getByRole('textbox', { name: '个人评价', exact: true }).inputValue() === '仅供本机验收的公开感想。')
  await page.evaluate(() => window.scrollTo(0, 0))
  check('public-navigation-remains-behind-open-detail', await page.evaluate(() => Boolean(document.elementFromPoint(20, 20)?.closest('#detailModal'))))
  await page.locator('#detailModal').getByRole('button', { name: /关闭/ }).last().click()
  await page.locator('input[placeholder*="输入番剧"]').fill('奇幻')
  check('showcase-existing-client-filter-still-works', await page.locator('.memphis-anime-list').getByText('A1 合成奇幻作品', { exact: false }).count() > 0)
  await page.reload()
  await page.locator('.memphis-anime-list').waitFor()
  check('showcase-deep-link-refresh-works', new URL(page.url()).pathname === '/showcase')
  await page.getByRole('link',{name:'番剧汇总首页',exact:true}).click()
  await page.goBack()
  await page.waitForURL(origin + '/showcase')
  await page.locator('.memphis-anime-list').getByText('A1 合成公开作品', { exact: false }).first().waitFor()
  check('browser-back-restores-showcase-route', new URL(page.url()).pathname === '/showcase')
  await page.goForward()
  await page.locator('#home-title').waitFor()

  for (const title of ['从一部找相似', '按题材翻一翻', '人物与制作', '为我推荐']) {
    await page.getByRole('link', { name: new RegExp(title) }).click()
    await page.waitForURL(origin + '/login')
    check(`discovery-entry-keeps-login-boundary-${title}`, new URL(page.url()).pathname === '/login')
    await page.goBack()
    await page.locator('#home-title').waitFor()
  }

  await journal.click()
  await page.waitForURL(origin + '/login')
  check('guest-ticket-keeps-login-boundary', await page.locator('.memphis-dashboard').count() === 0)
  await page.goto(origin + '/dashboard?view=plans#queue')
  await page.waitForURL(origin + '/login')
  await page.locator('input[autocomplete="username"]').fill('synthetic-user')
  await page.locator('input[autocomplete="current-password"]').fill('synthetic-password')
  await page.getByRole('button', { name: /进入我的手账房/ }).click()
  await page.waitForURL(origin + '/dashboard?view=plans#queue')
  await page.locator('.dashboard-return-home-cta').waitFor()
  check('login-restores-query-and-hash', new URL(page.url()).search === '?view=plans' && new URL(page.url()).hash === '#queue')
  await page.locator('.dashboard-return-home-cta').click()
  await page.waitForURL(origin + '/')
  await page.getByRole('link', { name: /回到我的手账/ }).waitFor()
  check('return-home-keeps-login-and-does-not-open-logout-dialog', await page.evaluate(() => Boolean(localStorage.getItem('anime_journal_access_token'))) && await page.locator('#logoutConfirmTitle').count() === 0)
  const journalPage = await context.newPage()
  await journalPage.goto(origin + '/discover')
  const signedCards = journalPage.locator('.discovery-card')
  const owned = signedCards.nth(1).locator('.discovery-entry-trigger')
  await owned.waitFor()
  for (const width of [1440, 390, 320]) {
    await journalPage.setViewportSize({width, height: 940})
    await signedCards.first().locator('.discovery-cover-link').evaluate(n => n.scrollIntoView({ block: 'start' }))
    await journalPage.evaluate(() => window.scrollBy(0, -120))
    await journalPage.screenshot({path:fileURLToPath(new URL('cards-' + width + '.png', output))})
    await owned.click()
    check('c1-journal-menu-' + width, (await owned.innerText()).includes('看过')
      && await journalPage.locator('.discovery-status-popover:popover-open button').count() === 4)
    await journalPage.keyboard.press('Escape')
    const menu = signedCards.first().locator('.discovery-action-menu')
    await menu.locator('summary').click()
    check('c1-more-actions-' + width, (await menu.innerText()).includes('资料纠错')
      && await menu.locator('div').first().evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth))
    await journalPage.keyboard.press('Escape')
  }
  const switchView = name => journalPage.getByRole('button', { name: '切换到' + name + '视图' })
  const beforeSwitch = countQueries()
  await journalPage.evaluate(() => window.scrollTo(0, 0))
  await switchView('列表').click()
  for (const width of [1440, 901, 801, 800, 761, 760, 481, 480, 390, 320]) {
    await journalPage.setViewportSize({width, height: 940})
    check('c2-list-' + width, await switchView('海报').count() === 1 && await signedCards.evaluateAll(cards =>
      document.documentElement.scrollWidth <= innerWidth && cards.length === 24 &&
      cards.every((card,i) => !i || card.offsetTop >= cards[i-1].offsetTop + cards[i-1].offsetHeight - 1)))
    if (![1440, 481, 390, 320].includes(width)) continue
    await journalPage.screenshot({path:fileURLToPath(new URL('list-' + width + '.png', output))})
    await owned.click()
    check('c2-owned-' + width, (await owned.innerText()).includes('看过')
      && await journalPage.locator('.discovery-status-popover:popover-open button').count() === 4)
    await journalPage.keyboard.press('Escape')
    const menu = signedCards.first().locator('.discovery-action-menu')
    await menu.locator('summary').click()
    check('c2-actions-' + width, (await menu.innerText()).includes('资料纠错'))
    await journalPage.keyboard.press('Escape')
    await journalPage.evaluate(() => window.scrollTo(0, 0))
  }
  check('c2-no-refetch', beforeSwitch === countQueries())
  let releaseCatalog
  heldCatalog = new Promise(resolve => { releaseCatalog = resolve })
  await journalPage.goto(origin + '/discover?tag=日常&sort=popular', {waitUntil:'domcontentloaded'})
  const placeholders = journalPage.locator('.discovery-skeletons .workspace-skeleton > i')
  await placeholders.first().waitFor()
  check('c2-list-loading', await placeholders.count() === 10 && (await placeholders.first().boundingBox()).width === 76
    && await journalPage.locator('.discovery-catalog [role=status]').count() === 1)
  await switchView('海报').click()
  check('c2-grid-loading', (await placeholders.first().boundingBox()).width > 100)
  await switchView('列表').click()
  releaseCatalog()
  heldCatalog = null
  const refCard = signedCards.nth(12)
  await refCard.evaluate(n => n.scrollIntoView({block:'center'}))
  const offset = () => refCard.evaluate(n => n.getBoundingClientRect().top - document.querySelector('.public-site-nav').getBoundingClientRect().bottom)
  const startOffset = await offset()
  await refCard.locator('.discovery-cover-link').click()
  await journalPage.locator('.discovery-detail-hero').waitFor()
  const overview = journalPage.locator('.work-overview')
  check('d1-release', await overview.locator('.discovery-detail-meta').evaluate(el =>
    ['2026年10月1日','秋季','TV','已放送'].every(label => el.innerText.includes(label))))
  check('d1-rating', (await overview.locator('.discovery-source-score').innerText()).includes('样本较少')
    && await overview.locator('.discovery-source-score a').getAttribute('href') === 'https://bgm.tv/subject/93')
  await overview.locator('.entry-detail-buttons').waitFor()
  const panels = journalPage.locator('.work-panels')
  const capturePanel = async name => {
    await panels.evaluate(el => el.scrollIntoView({block:'start'}))
    await journalPage.screenshot({path:fileURLToPath(new URL('panel-' + name + '.png', output))})
    check('d2-mobile-' + name, await panels.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  const preview = journalPage.locator('.work-upcoming')
  if(process.env.HOME_QA_TRACE)console.log('f5-test-clock-skew',Date.now()-await journalPage.evaluate(()=>Date.now()))
  await preview.waitFor()
  check('d2-preview', (await preview.innerText()).includes('第 8 集') && !await panels.locator('#work-panel').isVisible()
    && !calls.some(c => c.path === 'recommendations/series/93/workspace/' || c.path === 'recommendations/credits/subjects/93/'))
  const loads = () => calls.filter(c => c.path === 'airing/93/').length
  const initialLoads = loads()
  await preview.click()
  await panels.locator('.work-airing-next').waitFor()
  await capturePanel('airing')
  check('d2-shared-schedule', loads() === initialLoads && await panels.locator('[data-episode-key]').count() === 1)
  await panels.locator('#show-series').click()
  await panels.locator('.series-summary li').first().waitFor()
  await capturePanel('series')
  await panels.locator('.series-summary .rec-button').click()
  await journalPage.waitForURL('**/recommendations/series/93')
  await journalPage.goBack()
  await panels.locator('.series-summary li').first().waitFor()
  check('d2-exclusive', await panels.locator('.work-airing').count() === 0 && await panels.locator('.series-summary li').count() === 3)
  await panels.locator('#show-credits').click()
  await panels.locator('.credits-studios button').first().waitFor()
  await capturePanel('credits')
  await panels.locator('.credits-cast-toggle').click()
  await panels.locator('.credits-cast-list li').first().waitFor()
  check('d2-cast', await panels.locator('.credits-cast-list li').count() === 61 && await panels.locator('.series-summary').count() === 0)
  await journalPage.keyboard.press('Escape')
  check('d2-escape', !await panels.locator('#work-panel').isVisible() && await panels.locator('#show-credits:focus').count() === 1)
  await panels.locator('#show-airing').click()
  await journalPage.evaluate(() => scrollTo(0,0))
  for (const width of [320,390,620,780,781,1024,1440]) {
    await journalPage.setViewportSize({width,height:940})
    check('d1-overview-' + width, await overview.evaluate(el => document.documentElement.scrollWidth <= innerWidth
      && el.querySelector('h1').getBoundingClientRect().left > el.querySelector('.discovery-poster').getBoundingClientRect().right))
    check('d2-controls-' + width, await panels.locator('.work-switches').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    check('d1-schedule-' + width, await journalPage.locator('.work-airing').evaluate(el =>
      el.getBoundingClientRect().top >= document.querySelector('.work-overview').getBoundingClientRect().bottom))
    if ([320,390,1440].includes(width)) await journalPage.screenshot({path:fileURLToPath(new URL('detail-' + width + '.png', output))})
  }
  const storyButton = overview.locator('.discovery-synopsis button')
  await storyButton.click()
  check('d1-expanded', await storyButton.getAttribute('aria-expanded') === 'true'
    && await overview.locator('#work-story').evaluate(n => n.scrollHeight <= n.clientHeight + 1))
  await storyButton.click()
  check('d1-collapsed', await storyButton.getAttribute('aria-expanded') === 'false')
  const related = journalPage.locator('.related-works a')
  for (const width of [1440,961,768,390,320]) {
    await journalPage.setViewportSize({width,height:940})
    await journalPage.locator('.discovery-continue').evaluate(el => el.scrollIntoView({block:'center'}))
    await related.first().waitFor()
    check('d3-cards-' + width, await related.count() === 3 && await related.evaluateAll(links =>
      document.documentElement.scrollWidth <= innerWidth && links.every(link => link.innerText.includes('同为校园') && link.pathname !== '/discover/93')))
    if ([1440,390].includes(width)) await journalPage.screenshot({path:fileURLToPath(new URL('related-' + width + '.png', output))})
  }
  await related.first().click()
  await journalPage.waitForURL('**/discover/81')
  await journalPage.locator('.discovery-breadcrumb a').first().click()
  await journalPage.locator('[data-related="81"]:focus').waitFor()
  check('d3-back', journalPage.url().endsWith('/discover/93'))
  await related.first().click()
  await journalPage.waitForURL('**/discover/81')
  await journalPage.setViewportSize({width:1440, height:940})
  await journalPage.getByRole('link', {name:'← 返回动画目录', exact:true}).click()
  await refCard.locator('.discovery-cover-link:focus').waitFor()
  check('c2-resized-back', Math.abs(await offset() - startOffset) < 2 && await switchView('海报').isVisible()
    && new URL(journalPage.url()).searchParams.get('sort') === 'popular')
  let releaseSeason
  heldSeason = new Promise(resolve => { releaseSeason = resolve })
  await journalPage.goto(origin+'/season?sort=popular&tag=日常')
  const layouts = journalPage.locator('.season-layout')
  const setSeasonLayout = name => layouts.getByText(name).click()
  await journalPage.locator('.season-placeholder').first().waitFor()
  for (const [name, count] of [['横卡',3],['海报',5],['横卡',3]]) {
    await setSeasonLayout(name)
    check('e4-loading-'+name,await journalPage.locator('.workspace-loading--season .season-grid').evaluate(el =>
      el.getAttribute('aria-hidden')==='true' && getComputedStyle(el).gridTemplateColumns.split(' ').length) === count)
  }
  heldSeason = null
  releaseSeason()
  const seasonCards = journalPage.locator('.season-card')
  await seasonCards.nth(5).waitFor()
  check('e3-dates', (await seasonCards.first().innerText()).includes('2026-10-01') &&
    (await seasonCards.nth(1).innerText()).includes('2026-10 ·'))
  check('e3-original', await seasonCards.locator('.season-original').count() === 5)
  check('e3-availability', (await seasonCards.nth(2).innerText()).includes('样本较少') &&
    await seasonCards.locator('.is-stale').count() === 3 && (await seasonCards.first().innerText()).includes('下集 第 11 集'))
  for (const width of [1440,1051,768,621,390,320]) {
    await journalPage.setViewportSize({width,height:940})
    await seasonCards.first().evaluate(el=>el.scrollIntoView({block:'start'}))
    check('e3-posters-'+width,await seasonCards.evaluateAll(cards=>document.documentElement.scrollWidth <= innerWidth && cards.every(card=>{
      const poster=card.querySelector('.discovery-poster').getBoundingClientRect()
      const badge=card.querySelector('.catalog-score').getBoundingClientRect()
      return Math.abs(poster.height-poster.width*1.5)<1 && badge.right<=poster.right && badge.left>=poster.left && card.scrollWidth<=card.clientWidth
    })))
    await journalPage.screenshot({path:fileURLToPath(new URL('cards-season-'+width+'.png',output))})
  }
  await seasonCards.nth(1).locator('.discovery-entry-trigger').click()
  check('e3-journal',await journalPage.locator('.discovery-status-popover:popover-open button').count() === 4)
  await journalPage.keyboard.press('Escape')
  const seasonMenu = seasonCards.first().locator('.discovery-action-menu')
  await seasonMenu.locator('summary').click()
  check('e3-actions',(await seasonMenu.innerText()).includes('资料纠错'))
  await journalPage.keyboard.press('Escape')
  const beforeLayout = seasonLoads(), seasonUrl = journalPage.url()
  await setSeasonLayout('海报')
  for (const [width,cols] of [[1440,5],[1000,4],[768,3],[390,2],[320,2]]) {
    await journalPage.setViewportSize({width,height:940})
    await seasonCards.first().evaluate(el=>el.scrollIntoView({block:'center'}))
    check('e4-grid-'+width,await seasonCards.evaluateAll((cards,n) =>
      getComputedStyle(cards[0].parentElement).gridTemplateColumns.split(' ').length===n &&
      document.documentElement.scrollWidth<=innerWidth && cards.every(c=>c.scrollWidth<=c.clientWidth),cols))
    check('e4-arrow-'+width, await seasonCards.evaluateAll(cards=>cards.every(card=>{
      const poster=card.querySelector('.season-cover').getBoundingClientRect()
      const arrow=card.querySelector('.season-info').getBoundingClientRect()
      return arrow.bottom<=poster.bottom && arrow.top>=poster.top && arrow.right<=poster.right && arrow.left>=poster.left
    })))
    check('e4-select-'+width,await journalPage.locator('.season-options select').evaluateAll(nodes=>nodes.every(el=>el.offsetWidth>=104)))
    await journalPage.screenshot({path:fileURLToPath(new URL('posters-season-'+width+'.png',output))})
  }
  check('e4-no-refetch',beforeLayout===seasonLoads() && journalPage.url()===seasonUrl)
  await journalPage.reload()
  await seasonCards.first().waitFor()
  check('e4-remember',await layouts.getByText('海报').getAttribute('aria-pressed')==='true')
  await seasonCards.first().getByRole('link',{name:/^查看放送/}).click()
  await journalPage.locator('#show-airing[aria-expanded=true]').waitFor()
  check('e3-direct',await journalPage.locator('#show-airing').evaluate(el=>el === document.activeElement))
  await journalPage.goBack()
  await seasonCards.first().locator('.season-cover:focus').waitFor()
  check('e4-back',journalPage.url()===seasonUrl && await layouts.getByText('海报').getAttribute('aria-pressed')==='true')
  await setSeasonLayout('横卡')
  broadcastMode='timeline'
  await journalPage.clock.setFixedTime(new Date('2026-12-15T20:15:00+08:00'))
  await journalPage.goto(origin+'/season?view=week&date=2026-12-15')
  const signedEpisode=journalPage.locator('.airing-row[data-next]')
  await signedEpisode.locator('.discovery-entry-trigger').waitFor()
  const journalReads=()=>calls.filter(c=>c.path==='discovery/journal/').length
  const previousReads=journalReads()
  await wake(journalPage)
  await journalPage.waitForTimeout(160)
  check('h1-journal-focus',previousReads===journalReads())
  await journalPage.setViewportSize({width:1440,height:900})
  check('h2-stable-actions',await signedEpisode.evaluate(row=>{
    const status=row.querySelector('.discovery-entry-trigger').getBoundingClientRect()
    const plan=row.querySelector('.airing-actions>button').getBoundingClientRect()
    return status.width>=110&&plan.top>=status.bottom
  }))
  check('e6-signed', (await signedEpisode.innerText()).includes('看过'))
  for (const width of [1440,390,320]) {
    await journalPage.setViewportSize({width,height:900})
    await signedEpisode.evaluate(el=>el.scrollIntoView({block:'center'}))
    check('h2-rail-'+width,await signedEpisode.evaluate(row=>{
      const rail=row.getBoundingClientRect().left+parseFloat(getComputedStyle(row).getPropertyValue('--rail'))
      const buttons=[...document.querySelectorAll('.broadcast-timeline .discovery-entry-trigger')]
      return buttons.length===3&&buttons.every(b=>b.getBoundingClientRect().left>rail&&Math.abs(b.offsetWidth-buttons[0].offsetWidth)<2)
    }))
    check('e6-signed-width-'+width,await signedEpisode.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth))
    if (width<600) check('e6-pager-'+width,await journalPage.locator('.airing-pagination').first().evaluate(el=>
      el.lastElementChild.getBoundingClientRect().right<=innerWidth-70 && el.offsetHeight<=46))
    await journalPage.screenshot({path:fileURLToPath(new URL('signed-timeline-'+width+'.png',output))})
  }
  await signedEpisode.locator('.discovery-action-menu summary').click()
  check('e6-more',(await signedEpisode.innerText()).includes('资料纠错'))
  await journalPage.keyboard.press('Escape')
  await signedEpisode.locator('.discovery-entry-trigger').click()
  check('e6-status',await journalPage.locator('.discovery-status-popover:popover-open button').count()===4)
  broadcastMode='fresh'
  await journalPage.goto(origin+'/pick')
  await journalPage.locator('.pick-sources button').last().click()
  check('g1-private-intent',pickReads().length===guestPicks)
  await journalPage.locator('.pick-primary').click()
  await journalPage.locator('.pick-card').first().waitFor()
  check('g4-private',await journalPage.locator('.pick-arrange').count()===3 &&
    !await journalPage.locator('.pick-card .catalog-score,.pick-votes,.pick-card .discovery-member-actions').count() &&
    await journalPage.locator('.pick-card').first().evaluate(el=>!el.style.transform))
  check('g1-private',pickReads().at(-1).path==='quick-pick/v2/mine/' && await journalPage.locator('.pick-cover').first().getAttribute('href')==='/dashboard?record=71')
  await journalPage.locator('.pick-pin').nth(1).click()
  await journalPage.getByLabel('只从保留中选').check()
  await journalPage.locator('.pick-decide').click()
  check('g85-private',await journalPage.locator('[data-slot="2"] .pick-stamp').count()===1&&await journalPage.locator('.pick-turn a').last().getAttribute('href')==='/dashboard?arrange=72')
  check('g6-private', (await journalPage.locator('.pick-turn a').last().getAttribute('href')).startsWith('/dashboard?arrange=') && pickReads().length===guestPicks+1)
  await journalPage.locator('.pick-sources button').first().click()
  await journalPage.locator('.pick-primary').click()
  const pickRows=journalPage.locator('.pick-card')
  await pickRows.first().locator('.discovery-entry-trigger').waitFor()
  check('g4-owned',(await pickRows.nth(1).innerText()).includes('看过'))
  await pickRows.nth(1).locator('.discovery-action-menu summary').click()
  check('g4-menu',(await pickRows.nth(1).innerText()).includes('资料纠错'))
  await journalPage.locator('.pick-decide').click()
  const beforePlan=calls.length
  await journalPage.locator('.pick-turn').getByText('安排观看',{exact:true}).click()
  await journalPage.getByText('加入观看计划',{exact:true}).first().waitFor()
  check('g6-plan-confirm',!calls.slice(beforePlan).some(c=>c.method==='POST'))
  await journalPage.keyboard.press('Escape')
  await journalPage.goto(origin+'/rankings?mine=hide_completed')
  const signedRanks = journalPage.locator('.ranking-row')
  await signedRanks.first().locator('.discovery-entry-trigger').waitFor()
  const footprint=journalPage.locator('.ranking-footprint')
  check('f7-footprint', (await footprint.innerText()).includes('看过 1'))
  await journalPage.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.mockLink=text}}}))
  await journalPage.locator('.ranking-share').click()
  check('f7-share',await journalPage.evaluate(()=>window.mockLink===location.origin+'/rankings?view=merit'))
  await journalPage.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}})
  await journalPage.locator('.ranking-share').click()
  check('f7-manual', await journalPage.locator('.ranking-manual input').inputValue()===origin+'/rankings?view=merit')
  check('f3-public-positions', await journalPage.locator('.rank-feature').count()===1 &&
    (await signedRanks.locator('.ranking-ordinal').allTextContents()).join()==='02,04,07,10')
  for (const width of [1440,1101,801,390,320]) {
    await journalPage.setViewportSize({width,height:850})
    check('f7-width-'+width,await journalPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    check('f3-actions-'+width, await signedRanks.evaluateAll(rows=>rows.every(row=>{
      const actions=row.querySelector('.discovery-member-actions')
      return actions.scrollWidth<=actions.clientWidth+1 && row.scrollWidth<=row.clientWidth+1
    })))
  }
  await signedRanks.nth(1).locator('.discovery-action-menu summary').click()
  check('f3-more',(await signedRanks.nth(1).innerText()).includes('资料纠错'))
  await journalPage.keyboard.press('Escape')
  await signedRanks.nth(1).locator('.discovery-entry-trigger').click()
  check('f3-status',await journalPage.locator('.discovery-status-popover:popover-open button').count()===4)
  await journalPage.goto(origin+'/rankings?view=data')
  const repAction=journalPage.locator('.ranking-mini-row').nth(1).locator('.discovery-entry-trigger')
  await repAction.waitFor()
  check('f7-public-stats',await journalPage.locator('.ranking-footprint').count()===0)
  check('f5-signed', (await repAction.innerText()).includes('看过') &&
    await journalPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await repAction.click()
  check('f5-menu',await journalPage.locator('.discovery-status-popover:popover-open button').count()===4)
  await journalPage.close()

  await page.evaluate(() => window.scrollTo({ top: 215, behavior: 'instant' }))
  const ticketY = () => ticket.evaluate(node => node.getBoundingClientRect().top)
  const reducedY = await ticketY()
  await journal.click()
  await page.locator('.dashboard-return-home-cta').waitFor()
  check('ticket-opens-at-top-with-reduced-motion', await page.evaluate(() => scrollY === 0
    && !document.querySelector('.dashboard-memphis-console').style.transform))
  await page.goBack()
  await page.locator('.public-home-personal.is-restored').waitFor()
  check('ticket-back-restores-without-motion', Math.abs(await ticketY() - reducedY) < 5
    && await ticket.evaluate(node => node.getAnimations({ subtree: true }).length === 0))

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await journal.hover()
  await page.waitForTimeout(350)
  check('ticket-hover-lifts-and-advances-arrow', await ticket.evaluate(node =>
    getComputedStyle(node).translate.includes('-3px') && getComputedStyle(node.querySelector('.public-home-action span')).translate.includes('4px')))
  await page.screenshot({ path: fileURLToPath(new URL('ticket-hover.png', output)) })
  await journal.click()
  await page.locator('.dashboard-return-home-cta').waitFor()
  await page.waitForTimeout(350)
  check('repeat-ticket-entry-clears-transform', await page.locator('.dashboard-memphis-console').evaluate(node => !node.style.transform))
  await page.mouse.move(0, 0)
  await page.locator('.dashboard-return-home-cta').click()
  await page.locator('.public-home-personal.is-restored').waitFor()
  await page.waitForTimeout(450)
  check('ticket-return-restores-position-and-focus', await page.evaluate(() => scrollY === 215)
    && await journal.evaluate(link => document.activeElement === link))
  await page.emulateMedia({ reducedMotion: 'reduce' })

  const profileReads = () => calls.filter(call => call.path === 'user/profile/').length
  const before = profileReads()
  await page.getByRole('link', { name: '翻看站长的手账', exact: true }).click()
  await page.locator('.memphis-anime-list').waitFor()
  await page.getByRole('link', { name: '精选专栏', exact: true }).last().click()
  await page.waitForURL(origin + '/featured')
  check('featured-uses-shared-navigation', await navigation.getByRole('link').count() === 5
    && await page.locator('.public-home-nav').count() === 1)
  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '手账广场', exact: true }).click()
  await page.waitForURL(origin + '/universe')
  check('universe-uses-shared-navigation', await navigation.getByRole('link').count() === 5
    && await page.locator('.public-home-nav').count() === 1)
  await page.locator('.universe-pop-art img').evaluate(image => image.decode())
  check('universe-uses-distinct-new-r2-artwork', await page.locator('.universe-pop-art img').evaluate(image => image.currentSrc.includes('/site-artwork/iroha-kaguya/') && image.complete && image.naturalWidth > 0))
  await page.screenshot({ path: fileURLToPath(new URL('universe-new-artwork.png', output)), fullPage: true })
  check('public-pages-share-one-session-probe', profileReads() === before)
  await page.getByRole('link',{name:'番剧汇总首页',exact:true}).click()
  check('return-home-has-no-hidden-content-gate', await page.locator('#home-title').evaluate(element => getComputedStyle(element.closest('.public-home-hero')).opacity === '1'))

  await page.getByRole('navigation', { name: '网站导航' }).getByRole('link', { name: '我的手账', exact: true }).click()
  await page.locator('.dashboard-return-home-cta').waitFor()
  await page.locator('.memphis-dashboard button[aria-haspopup="menu"]:visible').first().click()
  await page.getByRole('menuitem', { name: /退出登录/ }).click()
  await page.locator('#logoutConfirmTitle').waitFor()
  check('explicit-logout-still-requires-confirmation', await page.evaluate(() => Boolean(localStorage.getItem('anime_journal_access_token'))))
  await page.getByRole('button', { name: '确认退出', exact: true }).click()
  await page.waitForURL(origin + '/login')
  check('explicit-logout-clears-session', await page.evaluate(() => !localStorage.getItem('anime_journal_access_token') && !localStorage.getItem('anime_journal_refresh_token')))

  profileUnauthorized = true
  await page.evaluate(value => { localStorage.setItem('anime_journal_access_token', value); localStorage.setItem('anime_journal_refresh_token', 'synthetic-refresh') }, token)
  await page.goto(origin + '/')
  await page.getByRole('link', { name: /开始我的手账/ }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.public-home-personal')?.getAttribute('aria-busy') || document.querySelector('.public-home-personal').getAttribute('aria-busy') === 'false')
  check('expired-login-does-not-redirect-public-home', new URL(page.url()).pathname === '/')
  await page.goto(origin + '/shared/SyntheticOwner')
  await page.getByRole('heading', { name: /合成公开用户 的番剧汇总/ }).waitFor()
  check('legacy-shared-journal-route-remains-public', new URL(page.url()).pathname === '/shared/SyntheticOwner')

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // A fresh document is required here: returning routes intentionally skip the
  // full entrance. Test actual animation, not an empty selector or old session.
  await page.goto(origin + '/')
  await page.waitForTimeout(1100)
  check('gsap-entrance-clears-temporary-styles', await page.locator('[data-home-motion]').evaluateAll(elements => elements.length > 10 && elements.every(element => !element.style.opacity && !element.style.transform)))
  await page.getByRole('link', { name: '翻看站长的手账', exact: true }).click()
  await page.waitForURL(origin + '/showcase')
  await page.getByRole('link',{name:'番剧汇总首页',exact:true}).click()
  check('route-return-does-not-replay-hero-entrance', await page.locator('.public-home-art-scene').evaluate(element => !element.style.transform && !element.style.opacity))
  await page.waitForTimeout(250)
  check('short-return-clears-ticket-inline-styles', await page.locator('.public-home-personal').evaluate(element => !element.style.opacity && !element.style.transform))
  failArtwork = true
  await page.reload()
  await page.waitForFunction(() => document.querySelector('.public-home-character')?.currentSrc.includes('/artwork/'))
  await page.locator('.public-home-character').evaluate(image => image.decode())
  check('r2-image-failure-uses-available-local-fallback', await page.locator('.public-home-character').evaluate(image => image.currentSrc.startsWith(location.origin) && image.naturalWidth > 0))
  failLocalArtwork = true
  await page.reload()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.public-home-character')).visibility === 'hidden')
  check('both-image-failures-keep-content-and-links-usable', await page.getByRole('link', { name: '翻看站长的手账', exact: true }).isVisible() && await page.locator('.public-home-ring').isVisible())
  await page.emulateMedia({ reducedMotion: 'reduce' })
  failArtwork = false
  failLocalArtwork = false
  await page.reload()
  check('reduced-motion-starts-with-visible-unanimated-content', await page.locator('[data-home-motion]').evaluateAll(elements => elements.length > 10 && elements.every(element => !element.style.opacity && !element.style.transform)))

  const ownerAvatar = page.locator('.public-home-feature-ring img')
  await ownerAvatar.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('.public-home-feature-ring img')?.naturalWidth > 0)
  check('a2-owner-avatar-comes-from-public-owner-profile', await page.getByRole('img', { name: 'XHcode 的头像' }).isVisible())
  check('a2-owner-wording-is-consistent', await page.getByRole('link', { name: '翻看站长的手账', exact: true }).count() === 1
    && await page.getByText('站长的公开记录', { exact: true }).count() === 1
    && await page.locator('.public-site-footer').getByRole('link', { name: '站长的手账', exact: true }).count() === 1)
  const query = page.locator('.public-home-search input')
  const scope = page.getByRole('combobox', { name: '搜索范围' })
  await query.fill('   ')
  check('catalog-default-ignores-blank-input', await scope.inputValue() === 'catalog'
    && await page.getByRole('button', { name: '搜索动画目录' }).isDisabled())
  await query.fill('  奇幻 & 春+夏  ')
  await query.dispatchEvent('compositionstart')
  await query.press('Enter')
  check('composition-does-not-navigate', page.url() === origin + '/')
  await query.dispatchEvent('compositionend')
  await query.press('Enter')
  await page.waitForURL(/\/discover\?q=/)
  await page.locator('#discovery-title').waitFor()
  check('catalog-search-encodes-and-trims-title', new URL(page.url()).searchParams.get('q') === '奇幻 & 春+夏')
  await page.goBack()
  await query.waitFor()
  check('back-restores-catalog-query-and-focus', await query.inputValue() === '奇幻 & 春+夏'
    && await query.evaluate(input => document.activeElement === input))
  await scope.selectOption('showcase')
  check('changing-search-scope-keeps-input', await query.inputValue() === '奇幻 & 春+夏')
  await query.fill('奇幻')
  await page.getByRole('button', { name: '搜索公开记录', exact: true }).click()
  await page.waitForURL(/\/showcase\?search=/)
  await page.locator('.memphis-anime-list').getByText('A1 合成奇幻作品', { exact: false }).first().waitFor()
  check('a2-public-search-preserves-explicit-scope-and-bounded-page', new URL(page.url()).searchParams.get('page_size') === '24'
    && calls.some(call => call.path === 'showcase/' && new URLSearchParams(call.query).get('search') === '奇幻' && new URLSearchParams(call.query).get('page_size') === '24'))
  await page.goBack()
  await query.waitFor()
  check('back-restores-showcase-scope-and-query', await scope.inputValue() === 'showcase' && await query.inputValue() === '奇幻')
  await page.goto(origin + '/')
  await page.getByRole('link', { name: '阅读A1 合成公开作品的公开记录', exact: true }).click()
  await page.locator('#detailModal').waitFor()
  check('a2-selected-record-opens-the-exact-public-detail', new URL(page.url()).searchParams.get('record') === '71' && await page.locator('#detailModal').getByText('A1 合成公开作品', { exact: false }).count() > 0)
  await page.locator('#detailModal').getByRole('button', { name: /关闭/ }).last().click()
  check('a2-closing-deep-linked-record-removes-only-record-intent', !new URL(page.url()).searchParams.has('record') && new URL(page.url()).searchParams.get('page_size') === '24')
  await page.goto(origin + '/')
  await page.getByRole('link', { name: /沿着这个主题翻一翻/ }).click()
  await page.waitForURL(/quick_filter=99/)
  await page.locator('.memphis-anime-list').waitFor()
  check('a2-theme-opens-public-filter-with-pagination', calls.some(call => call.path === 'showcase/' && new URLSearchParams(call.query).get('quick_filter') === '99'))

  await page.goto(origin + '/')
  const reading = page.locator('.public-home-reading-grid')
  await reading.waitFor()
  const owner = reading.locator('.public-home-feature')
  const ownerColors = () => owner.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).boxShadow].join('|'))
  const beforeHover = await ownerColors()
  await owner.hover()
  await page.waitForTimeout(250)
  check('coral-no-hover-tint-or-tape', beforeHover.startsWith('rgb(255, 127, 115)') && beforeHover === await ownerColors()
    && await page.locator('.public-home-feature,.public-home-personal').evaluateAll(nodes =>
      nodes.every(el => getComputedStyle(el, '::before').content === 'none')))
  for (const path of ['/universe', '/featured']) {
    await reading.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.locator('[aria-labelledby="home-records-title"][data-home-status="ready"]').waitFor()
    const offset = await reading.evaluate(node => node.getBoundingClientRect().top)
    await reading.locator('a[href="' + path + '"]').click()
    await page.waitForURL(origin + path)
    await navigation.waitFor()
    check('e-home-opens-original' + path, await navigation.getByRole('link').count() === 5
      && await page.locator('.public-home-nav').count() === 1)
    await page.goBack()
    await page.waitForFunction(y => {
      const grid = document.querySelector('.public-home-reading-grid')
      return grid && !document.querySelector('[data-home-loading="true"]') && Math.abs(grid.getBoundingClientRect().top - y) < 5
    }, offset)
    check('e-reading-position-restored' + path, new URL(page.url()).pathname === '/')
  }
  await page.locator('#home-records-title').scrollIntoViewIfNeeded()
  await page.locator('.public-home-preview-grid .public-home-preview').first().waitFor()
  check('a2-public-summaries-exclude-already-selected-records', await page.locator('.public-home-preview-grid .public-home-preview').count() === 3
    && !(await page.locator('.public-home-preview-grid').textContent()).includes('A1 合成公开作品'))
  await page.locator('#home-featured-title').scrollIntoViewIfNeeded()
  await page.locator('.public-home-column-preview').first().waitFor()
  check('e-one-column-uses-available-width', await page.locator('.public-home-column-preview').evaluate(card =>
    Math.abs(card.offsetWidth - card.parentElement.clientWidth) < 2))
  await page.locator('.public-home-column-preview').first().click()
  await page.locator('[data-entry-id="301"].is-home-target').waitFor()
  check('a3-featured-preview-locates-reviewed-card-without-opening-detail', new URL(page.url()).searchParams.get('entry') === '301' && await page.locator('#detailModal').count() === 0)
  await page.locator('[data-entry-id="301"]').click()
  await page.locator('#detailModal').waitFor()
  await page.locator('#detailModal').getByRole('button', { name: /关闭/ }).last().click()
  check('a3-explicit-detail-still-opens-and-closes', !new URL(page.url()).searchParams.has('entry'))

  failingHomeSection = 'records'
  await page.goto(origin + '/')
  await page.locator('#home-records-title').scrollIntoViewIfNeeded()
  const recordsSection = page.locator('section[aria-labelledby="home-records-title"]')
  await recordsSection.getByRole('button', { name: '重新读取' }).waitFor()
  check('a2-single-section-failure-keeps-selection-usable', await page.getByRole('link', { name: /沿着这个主题翻一翻/ }).count() === 1)
  failingHomeSection = ''
  await recordsSection.getByRole('button', { name: '重新读取' }).click()
  await recordsSection.locator('.public-home-preview').first().waitFor()
  check('a2-section-retry-recovers-independently', await recordsSection.locator('.public-home-preview').count() === 3)
  emptyHome = true
  await page.reload()
  await page.locator('#home-records-title').scrollIntoViewIfNeeded()
  await page.getByText('站长还没有公开收录作品，之后再来翻一翻吧。', { exact: true }).waitFor()
  check('a2-empty-public-data-shows-truthful-state-with-live-navigation', await page.getByRole('link', { name: '翻看站长的手账', exact: true }).count() === 1)
  emptyHome = false
  const pick = page.locator('.public-home-pick')
  customSelection = { kind: 'record', title: '山谷里的车站', reason: '这是一段单部精选的导语。',
    records: [{ ...homeRows[0], cover: '' }], href: homeRows[0].href }
  await page.reload()
  await pick.getByText('单部精选', { exact: true }).waitFor()
  check('d-single-pick-without-poster', await pick.locator('.fa-book-open').count() === 1
    && await pick.getByText(/阅读这部作品/).getAttribute('href') === homeRows[0].href)
  customSelection = { kind: 'theme', title: '末班电车之后，故事才刚开始', reason: '从一封没能寄出的信，到一趟开往海边的列车。',
    records: ['海边邮局', '星轨列车', '明日来信'].map((title, i) => ({ ...homeRows[i], title, position: 'top' })),
    href: '/showcase?record_ids=71%2C72%2C73&page_size=24#showcasePaginationTop' }
  await page.reload()
  await pick.getByText(/翻开这 3 部/).waitFor()
  check('d-manual-selection-preserves-editorial-order', await pick.locator('.public-home-pick-books a').evaluateAll(links =>
    links.map(a => new URL(a.href).searchParams.get('record')).join(',') === '71,72,73')
    && await pick.getByText(/翻开这 3 部/).getAttribute('href') === customSelection.href)
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    await pick.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.waitForFunction(() => [...document.querySelectorAll('.public-home-pick-books img')].every(img => img.naturalWidth))
    await page.locator('.public-home-selection').screenshot({ path: fileURLToPath(new URL('pick-' + width + '.png', output)) })
    check('d-poster-crops-' + width, await pick.locator('img').evaluateAll(images => images.length === 3 && images.every(image => {
      const style = getComputedStyle(image)
      const frame = image.parentElement.getBoundingClientRect()
      return style.objectPosition === '50% 0%' && style.objectFit === 'cover' && Math.abs(frame.width * 1.5 - frame.height) < 1
    })))
    await page.locator('#explore').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.locator('#explore').screenshot({ path: fileURLToPath(new URL('explore-' + width + '.png', output)) })
  }
  customSelection = undefined
  await page.setViewportSize({ width: 1440, height: 900 })
  revokedHomeRecord = true
  await page.goto(origin + '/showcase?record=71&page_size=24')
  await page.getByText(/这份记录暂时无法读取/).waitFor()
  check('a2-withdrawn-detail-never-reuses-stale-preview', await page.locator('#detailModal').count() === 0)
  revokedHomeRecord = false

  extraColumn = true
  const callStart = calls.length
  await page.goto(origin + '/')
  await reading.waitFor()
  check('e-reading-destinations', await reading.locator('a').evaluateAll(links =>
    links.map(a => a.pathname).join(',') === '/showcase,/featured,/universe'))
  check('e-season-shortcuts', await page.locator('.public-home-season a').evaluateAll(links =>
    links.map(a => a.getAttribute('href')).join(',') === '/season,/season?view=week'))
  for (const width of [1440, 1024, 961, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.locator('#home-featured-title').scrollIntoViewIfNeeded()
    await page.locator('.public-home-column-preview').first().waitFor()
    await page.locator('.public-home-preview-grid .public-home-preview').first().waitFor()
    check('e-two-featured-targets-' + width, await page.locator('.public-home-column-preview').evaluateAll(cards =>
      cards.map(card => card.search).join(',') === '?entry=301,?entry=302'))
    await reading.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.waitForFunction(() => document.querySelector('.public-home-feature-ring img')?.naturalWidth > 0)
    check('e-reading-layout-' + width, await reading.evaluate(grid => {
      const [owner, column, universe] = [...grid.querySelectorAll('a')].map(a => a.getBoundingClientRect())
      const avatar = grid.querySelector('.public-home-feature-ring').getBoundingClientRect()
      return Math.abs(avatar.top + avatar.bottom - owner.top - owner.bottom) <= 2
        && (innerWidth > 960 ? owner.right < column.left && column.right < universe.left
          : owner.bottom < column.top && column.bottom < universe.top)
    }))
    await page.locator('.public-home-public').screenshot({ path: fileURLToPath(new URL('reading-' + width + '.png', output)) })
    if (width === 1440) {
      await recordsSection.screenshot({ path: fileURLToPath(new URL('records.png', output)) })
      await page.locator('[aria-labelledby="home-featured-title"]').screenshot({ path: fileURLToPath(new URL('columns.png', output)) })
    }
    check(`a2-rich-home-no-horizontal-overflow-${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.screenshot({ path: fileURLToPath(new URL(`home-a2-${width}.png`, output)), fullPage: true })
  }
  check('a2-home-reads-only-three-bounded-public-modules', calls.slice(callStart).filter(call => call.path.startsWith('home/')).length === 3
    && !calls.slice(callStart).some(call => /^(records\/|showcase\/|recommendations\/)/.test(call.path)))
  await page.setViewportSize({ width: 3840, height: 3600 })
  check('a2-zoomed-out-home-footer-reaches-viewport-bottom', await page.locator('.public-site-footer').evaluate(footer => footer.getBoundingClientRect().bottom >= innerHeight - 1))
  check('a2-zoomed-out-home-background-fills-page', await page.evaluate(() => document.querySelector('.public-site-layout').getBoundingClientRect().height >= innerHeight))
  await page.screenshot({ path: fileURLToPath(new URL('home-a2-tall-viewport.png', output)), fullPage: true })
  check('no-browser-runtime-errors', report.errors.length === 0)
  console.log(JSON.stringify({ result: 'passed', checks: report.checks.length }))
} catch (error) {
  report.failure = error.message
  report.calls = calls
  report.dom = await page.evaluate(() => ({publicLayouts:document.querySelectorAll('.public-site-nav').length,showcases:document.querySelectorAll('.memphis-public').length,pathname:location.pathname})).catch(() => null)
  report.accessibility = await page.locator('body').ariaSnapshot().catch(() => '')
  await page.screenshot({ path: fileURLToPath(new URL('failure.png', output)), fullPage: true }).catch(() => {})
  throw error
} finally {
  await writeFile(new URL('report.json', output), JSON.stringify(report, null, 2))
  await browser.close()
}
