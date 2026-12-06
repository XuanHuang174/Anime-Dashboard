import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Link,useLocation,useSearchParams} from 'react-router-dom'
import useAiring from '../hooks/useAiring.js'
import {usePublicSession} from '../hooks/usePublicReturn.js'
import {airingOptions,airingTime,AIRING_STATES,AIRING_ZONES,civilDay,shiftDay} from '../utils/airing.js'
import {JOURNAL_SCOPES} from '../utils/season.js'
import {rememberDiscovery,discoveryPosition} from '../utils/discovery.js'
import DiscoveryJournalProvider,{DiscoveryJournalAction,DiscoveryDayPlanAction} from './DiscoveryJournal.jsx'
import SearchableSelect from './SearchableSelect.jsx'
import WorkspaceDisclosure from './WorkspaceDisclosure.jsx'
import PublicLoading from './PublicLoading.jsx'
import {AiringCalendarButton} from './AiringCalendarDialog.jsx'
import './AiringSchedule.css'

const SOURCE_LABELS={fresh:'分集排程',stale:'来源较旧 · 仅作参考',missing:'分集来源尚未发布'}
const referenceLabel=row=>row.precision==='unobserved'?'原排程未再次观察 · 待核对':row.precision==='conflict'?'来源排程有冲突 · 待核对':row.precision==='cycle'?'常规周期参考 · 分集时刻未确认':row.precision==='weekday'?`来源星期${['','一','二','三','四','五','六','日'][row.weekday]} · 时刻待确认`:'暂未收录可用排程'
function SourceNote({source}){return <div className={`airing-source is-${source.status}`}><strong>{SOURCE_LABELS[source.status]}</strong><span>{source.observed_at?`核对：${new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(source.observed_at))}（北京）`:''}</span><WorkspaceDisclosure label="来源与时间口径"><p>分集时刻来自 <a href="https://cal.syoboi.jp/" target="_blank" rel="noreferrer">Syoboi</a>，采用已核验频道集合中的较早电视排程。它不代表国内平台上线或本集已经更新；周期与平台资料参考 <a href="https://github.com/bangumi-data/bangumi-data" target="_blank" rel="noreferrer">Bangumi Data（CC BY 4.0）</a>。</p>{source.window&&<p>已采集窗口：{civilDay(new Date(source.window[0]))} 至 {civilDay(new Date(source.window[1]))}（不含终点）。窗口外不推算下一集。</p>}</WorkspaceDisclosure></div>}
const uniqueItems=rows=>[...new Map(rows.filter(r=>r.item).map(r=>[r.item.bangumi_id,r.item])).values()]

function Episode({row,tz,origin,privateView,onOpenRecord,editable}){
  const location=useLocation(),remember=()=>rememberDiscovery(location.key,{y:window.scrollY,item:row.item.bangumi_id})
  const canArrange=['scheduled','elapsed'].includes(row.state)&&Boolean(row.start)
  return <article className={`airing-row state-${row.state}`} data-work-id={row.item.bangumi_id}>
    <div className="airing-clock"><strong>{airingTime(row.start,tz)}</strong><small>{AIRING_STATES[row.state]}</small>{row.changed&&<span>时刻有调整</span>}</div>
    <Link className="airing-poster" to={row.item.href} state={{discoveryReturn:origin}} onClick={remember}>{row.item.cover?<img src={row.item.cover} alt="" loading="lazy"/>:<span>▤</span>}</Link>
    <div className="airing-copy"><Link to={row.item.href} state={{discoveryReturn:origin}} onClick={remember}><h3>{row.item.title}</h3></Link><p>第 {row.episode} 集 · {row.channel}</p><small>日本电视排程 · {AIRING_ZONES[tz]}</small>
      <WorkspaceDisclosure label={`频道与来源（${row.channels.length}）`}>{row.channels.map((c,i)=><p key={i}>{c.name} · {civilDay(new Date(c.start),tz)} {airingTime(c.start,tz)}{c.cancelled?' · 来源已撤销':c.conflict?' · 待核对':''} <a href={c.source_url} target="_blank" rel="noreferrer">来源 ↗</a></p>)}</WorkspaceDisclosure>
    </div><div className="airing-actions">{privateView?<><button type="button" onClick={()=>onOpenRecord(row.record_id)}>查看我的手账</button>{editable&&canArrange&&<button type="button" onClick={()=>onOpenRecord(row.record_id,{edit:true,plan:true,date:row.date})}>安排这天看</button>}</>:<><DiscoveryJournalAction item={row.item} secondary compact/>{canArrange&&<DiscoveryDayPlanAction item={row.item} day={row.date}/>}</>}</div>
  </article>
}

function References({rows,origin}){return <div className="airing-references">{rows.map(row=><article key={row.item.bangumi_id}><Link to={row.item.href} state={{discoveryReturn:origin}}><strong>{row.item.title}</strong></Link><p>{referenceLabel(row)}</p>{row.platforms.length>0&&<WorkspaceDisclosure label="平台参考">{row.platforms.map((p,i)=><p key={i}>{p.site_title} · {p.regions.join('／')||'地区待核对'}{p.cycle?` · 周期 ${p.cycle.interval}`:''}（非分集上线证明）</p>)}</WorkspaceDisclosure>}<Link to={row.item.href} state={{discoveryReturn:origin}}>查看资料 ↗</Link></article>)}</div>}

export default function AiringWorkspace({privateView=false,active=true,onOpenRecord,editable=false,refreshKey=0}){
  const location=useLocation(),[params,setParams]=useSearchParams(),login=usePublicSession()
  const root=useRef(null),restored=useRef(null)
  const opts=airingOptions(params,privateView),mine=privateView?opts.mine:params.get('mine')||'',ownerView=privateView||Boolean(mine)
  const query=new URLSearchParams({...opts,...(ownerView?{mine,layers:privateView?opts.layers:'broadcast'}:{})})
  for(const key of ['page','reference_page','snapshot'])if(params.has(key))query.set(key,params.get(key))
  const enabled=active&&(!ownerView||login.authenticated&&!login.checking)
  const state=useAiring(query.toString(),{privateView:ownerView,enabled,refreshKey}),data=state.data
  const origin={pathname:location.pathname,search:location.search,key:location.key,index:window.history.state?.idx}
  const update=patch=>{const next=new URLSearchParams(params);for(const key of ['page','reference_page','snapshot'])next.delete(key);Object.entries(patch).forEach(([key,value])=>value===''?next.delete(key):next.set(key,String(value)));setParams(next)}
  const page=(key,n)=>{const next=new URLSearchParams(params);next.set(key,String(n));next.set('snapshot',data.snapshot);setParams(next)}
  const rows=data?.results||[],items=useMemo(()=>uniqueItems(rows),[rows])
  const groups=[...new Set(rows.map(row=>row.date))]
  useLayoutEffect(()=>{if(!data||restored.current===location.key)return;restored.current=location.key;const saved=discoveryPosition(location.key);if(saved){const anchor=root.current?.querySelector(`[data-work-id="${saved.item}"]`);if(anchor)anchor.scrollIntoView({block:'center',behavior:'instant'});else window.scrollTo({top:saved.y,behavior:'instant'})}},[data,location.key])
  return <section ref={root} className="airing-workspace" data-span={opts.span} aria-label={privateView?'我的站内日历':'新集放送日程'}>
    <div className="airing-toolbar"><div className="airing-view-tabs"><button type="button" aria-pressed={opts.span==='day'} onClick={()=>update({span:'day'})}>按日</button><button type="button" aria-pressed={opts.span==='week'} onClick={()=>update({span:'week'})}>按周</button></div><div className="airing-date-controls"><button type="button" aria-label="上一段日程" onClick={()=>update({date:shiftDay(opts.date,opts.span==='day'?-1:-7)})}>←</button><label><span className="airing-date-label">查看日期</span><input aria-label="日程日期" type="date" value={opts.date} onChange={e=>e.target.value&&update({date:e.target.value})}/></label><button type="button" aria-label="下一段日程" onClick={()=>update({date:shiftDay(opts.date,opts.span==='day'?1:7)})}>→</button><button type="button" onClick={()=>update({date:civilDay(new Date(),opts.tz)})}>回到今天</button></div><label>显示时区<select aria-label="日程时区" value={opts.tz} onChange={e=>update({tz:e.target.value})}>{Object.entries(AIRING_ZONES).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label></div>
    <div className="airing-filters"><label>观看范围<select aria-label="日程观看范围" value={mine} onChange={e=>update({mine:e.target.value})}>{Object.entries(JOURNAL_SCOPES).filter(([k])=>!privateView||k).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>{privateView?<label>显示内容<select aria-label="日历内容图层" value={opts.layers} onChange={e=>update({layers:e.target.value})}><option value="both">放送与我的安排</option><option value="broadcast">仅新集放送</option><option value="plans">仅我的安排</option></select></label>:<><details className="airing-filter-more" open={Boolean(opts.tag||opts.type)||undefined}><summary>更多筛选{opts.tag||opts.type?' · 已选':''}</summary><div className="airing-filter-fields"><div><label htmlFor="airing-topic">题材</label><SearchableSelect id="airing-topic" label="放送题材" value={opts.tag} options={data?.filters.tags||[]} onChange={tag=>update({tag})} allOption={{value:'',label:'不限题材'}} contained/></div><label>作品形式<select aria-label="放送作品形式" value={opts.type} onChange={e=>update({type:e.target.value})}><option value="">TV / WEB</option><option>TV</option><option>WEB</option></select></label></div></details><Link to="/dashboard?calendar=1">我的日历 ↗</Link></>}</div>
    <div className="airing-subscription-entry"><AiringCalendarButton editable={!privateView||editable}/></div>
    {privateView&&<p className="airing-legend"><span>● 新集放送 · 具体时刻</span><span>■ 我的安排 · 全天日期，不换算时区</span></p>}{privateView&&<p className="airing-muted">观看范围只筛选新集放送；我的安排显示当前活跃计划。</p>}
    {ownerView&&!login.authenticated?<div className="airing-empty"><h3>登录后查看自己的日程</h3><Link to="/login" state={{from:location}}>登录并返回 ↗</Link></div>:<>
    {state.status==='loading'&&<PublicLoading label="正在核对放送与日历" onRetry={state.reload}/>}
    {state.status==='error'&&<div role="alert" className="airing-empty"><p>{state.error?.response?.data?.detail||'日程暂未读取，请重试。'}</p><button type="button" onClick={()=>{if(params.has('snapshot'))update({});else state.reload()}}>重新读取日程</button></div>}
    {data&&<><SourceNote source={data.source}/><header className="airing-result-heading"><h2>{data.period_start}{opts.span==='week'?` — ${shiftDay(data.period_end,-1)}`:''}</h2><span>{data.count} 项 · 第 {data.page} / {data.pages} 页</span><button type="button" onClick={()=>{if(params.has('snapshot'))update({});else state.reload()}}>刷新日程</button></header>
      {privateView&&opts.layers!=='broadcast'&&data.plan_coverage?.without_exact_date>0&&<p className="airing-muted">{data.plan_coverage.without_exact_date} 个当前计划尚无具体日期，仍可在计划列表管理。</p>}
      <DiscoveryJournalProvider items={items}>{groups.map(day=><section className="airing-day" key={day}><h3>{day} <small>周{['日','一','二','三','四','五','六'][new Date(day+'T00:00:00Z').getUTCDay()]}</small></h3>{rows.filter(r=>r.date===day).map(row=>row.kind==='plan'?<article className="airing-row airing-plan" key={row.key}><div className="airing-clock"><strong>全天</strong><small>我的观看安排</small></div><div className="airing-copy"><h3>{row.title}</h3><p>优先级 {row.priority} · 私人计划</p></div><div className="airing-actions"><button type="button" onClick={()=>onOpenRecord(row.record_id)}>查看安排</button>{editable&&<button type="button" onClick={()=>onOpenRecord(row.record_id,{edit:true,plan:true})}>调整安排</button>}</div></article>:<Episode key={row.key} {...{row,tz:opts.tz,origin,privateView,onOpenRecord,editable}}/>)}</section>)}</DiscoveryJournalProvider>
      {!rows.length&&<div className="airing-empty"><h3>这段日期暂没有匹配的日程。</h3><p>不代表当天一定没有放送；未公布分集时刻的作品保留在下方参考区。</p></div>}
      <div className="airing-pagination"><button type="button" disabled={data.page<=1} onClick={()=>page('page',data.page-1)}>上一页日程</button><span>{data.page} / {data.pages}</span><button type="button" disabled={data.page>=data.pages} onClick={()=>page('page',data.page+1)}>下一页日程</button></div>
      {data.reference_count>0&&<details className="airing-reference-section" open={!rows.length||undefined}><summary>未确定分集时刻的作品 · {data.reference_count} 部</summary><p>星期、周期仅供参考，不对应某个已确认日期，也不会生成零点事件。</p><References rows={data.references} origin={origin}/><div className="airing-pagination"><button type="button" disabled={data.reference_page<=1} onClick={()=>page('reference_page',data.reference_page-1)}>上一页参考</button><span>{data.reference_page} / {data.reference_pages}</span><button type="button" disabled={data.reference_page>=data.reference_pages} onClick={()=>page('reference_page',data.reference_page+1)}>下一页参考</button></div></details>}
    </>}
    </>}
  </section>
}

function DetailEpisode({row}){
  return <li><strong>第 {row.episode} 集</strong><span>{row.date} {airingTime(row.start,'Asia/Shanghai')}（北京）</span><small>{AIRING_STATES[row.state]}{row.changed?' · 时刻有调整':''}</small><WorkspaceDisclosure label={`查看第 ${row.episode} 集的频道`}>{row.channels.map((c,i)=><p key={i}>{c.name} · {civilDay(new Date(c.start))} {airingTime(c.start,'Asia/Shanghai')}{c.cancelled?' · 已撤销':''} <a href={c.source_url} target="_blank" rel="noreferrer">来源 ↗</a></p>)}</WorkspaceDisclosure></li>
}
export function WorkAiring({item}){
  const state=useAiring('tz=Asia%2FShanghai',{work:item.bangumi_id}),[expanded,setExpanded]=useState(false)
  const rows=state.data?.results||[]
  return <section className="work-airing" aria-label="作品放送安排"><h2>放送安排</h2>
    {state.status==='loading'?<p role="status">正在核对分集安排…</p>:state.status==='error'?<p role="alert">排程暂未读取。<button type="button" onClick={state.reload}>重新核对放送</button></p>:<>
      <SourceNote source={state.data.source}/>
      {state.data.next_episode&&<div className="work-airing-next"><strong>下一条已公布排程 · 第 {state.data.next_episode.episode} 集</strong><span>{state.data.next_episode.date} {airingTime(state.data.next_episode.start,'Asia/Shanghai')}（北京）</span></div>}
      {rows.length?<ol>{(expanded?rows:rows.slice(0,4)).map(row=><DetailEpisode key={row.key} row={row}/>)}</ol>:<p>暂未收录未来 31 天内可用的分集安排。</p>}
      {rows.length>4&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?'收起近期排程 −':`展开其余已收录排程 ＋（${rows.length-4} 条）`}</button>}
      {state.data.references.length>0&&<References rows={state.data.references} origin={{pathname:'/discover',search:''}}/>}
      <div className="airing-subscription-entry"><Link to="/season?view=week">查看完整放送日程 ↗</Link><AiringCalendarButton work={item.bangumi_id}/></div>
      <p>这里只展示来源已经公布的排程，不推算整季集数。{state.data.count>rows.length?`此处最多展示 ${rows.length} / ${state.data.count} 条，可到日程按日期继续查看。`:''}</p>
    </>}
  </section>
}

export function HomeAiring(){const login=usePublicSession();return login.authenticated&&!login.checking?<HomeAiringRows/>:null}
function HomeAiringRows(){const location=useLocation(),state=useAiring('mine=watching&layers=broadcast&span=week&upcoming=1',{privateView:true});const upcoming=state.data?.results.filter(r=>r.state==='scheduled').slice(0,3)||[];return <section className="home-airing"><header><h2>我的在看 · 近期放送</h2><Link to="/dashboard?calendar=1">打开我的日历 ↗</Link></header><small className="airing-muted">北京时间 · 本周日本电视排程</small>{state.status==='loading'?<div className="airing-home-skeleton" role="status">正在核对近期放送…</div>:state.status==='error'?<p>近期日程暂未读取。<button type="button" onClick={state.reload}>重试</button></p>:upcoming.length?<ul>{upcoming.map(row=><li key={row.key}><span>{row.date} {airingTime(row.start,'Asia/Shanghai')}</span><Link to={row.item.href} state={{discoveryReturn:{pathname:'/',search:location.search,key:location.key,index:window.history.state?.idx}}}>{row.item.title} · 第 {row.episode} 集 ↗</Link></li>)}</ul>:<p>{state.data?.source.status==='stale'?'来源较旧，可到我的日历查看上次排程。':'这周暂无已确定时刻的在看作品，可到放送日程继续查找。'}</p>}</section>}
