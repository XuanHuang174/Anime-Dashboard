import { useEffect,useLayoutEffect,useRef,useState } from 'react'
import { Link,useLocation,useSearchParams } from 'react-router-dom'
import api from '../api/api.js'
import { DiscoveryPoster,DiscoveryRating } from './Discover.jsx'
import DiscoveryJournalProvider,{ DiscoveryJournalAction } from '../components/DiscoveryJournal.jsx'
import BackToTop from '../components/BackToTop.jsx'
import { discoveryPosition,rememberDiscovery } from '../utils/discovery.js'
import { rankingOptions,rankingQuery,rankingNavigation,validateRankings,rankingTime,RANKING_VIEWS,SCORE_LABELS,RANKING_SCOPES } from '../utils/rankings.js'
import { usePublicSession } from '../hooks/usePublicReturn.js'
import useSeriesSession,{seriesSession} from '../hooks/useSeriesSession.js'
import '../styles/rankings.css'

function Distribution({title,rows,label,onSelect,note}) {
  const max=Math.max(1,...rows.map(r=>r.count))
  return <section className="ranking-distribution"><h3>{title}</h3><p>{note}</p><div className="ranking-bars">{rows.map((row,i)=>{
    const content=<><span>{label(row)}</span><i aria-hidden="true" style={{'--bar':`${100*row.count/max}%`}}/><strong>{row.count.toLocaleString()}</strong></>
    return onSelect?<button type="button" key={i} disabled={!row.count} onClick={()=>onSelect(row)} aria-label={`${label(row)}：${row.count} 部，查看作品`}>{content}</button>:<div key={i}>{content}</div>
  })}</div></section>
}

export default function Rankings() {
  const session=useSeriesSession(),login=usePublicSession()
  return <RankingsWorkspace key={session} session={session} authenticated={login.authenticated&&!login.checking&&session!=='anonymous'}/>
}

function RankingsWorkspace({session,authenticated}) {
  const location=useLocation(),[params,setParams]=useSearchParams()
  const root=useRef(null),target=useRef(null),pending=useRef(null),restoring=useRef(false),keyboard=useRef(false)
  const [filtersOpen,setFiltersOpen]=useState(false)
  const [notice,setNotice]=useState('')
  const [attempt,retry]=useState(0),[resource,setResource]=useState({status:'loading'})
  let parsed,parseError
  try{parsed=rankingOptions(params)}catch(error){parseError=error}
  const view=parsed?.view||'merit',options=parsed?.options,mine=parsed?.mine||''
  const state=mine&&!authenticated?{status:'login'}:resource.query===location.search?resource:{status:'loading'},data=state.data,stats=state.stats,ready=state.status==='ready'
  const selection=data?.options||options
  useEffect(()=>{
    if(mine&&!authenticated)return
    const controller=new AbortController(),query=location.search
    setResource({status:'loading',query})
    async function load(){
      const intent=rankingOptions(new URLSearchParams(query)),{options,page,context,mine}=intent
      const get=async(kind,query)=>validateRankings((await api.get(`rankings/${mine?'mine/':kind==='list'?'':kind+'/'}?${query}${mine?'&mine='+mine:''}`,{signal:controller.signal,optionalAuth:true,connectionRetry:false})).data,kind,options,kind==='stats'?1:page,{mine,session})
      let stats,data
      if(intent.view==='data'){
        stats=await get('stats',rankingQuery(options,{context}))
        data=await get('explore',rankingQuery(options,{context:stats.context,page}))
        if(data.context!==stats.context||data.source.snapshot!==stats.source.snapshot||data.source.revision!==stats.source.revision||data.count!==stats.statistics.sample_count)throw new Error('统计与作品列表版本不一致，请重新读取。')
      }else data=await get('list',rankingQuery(options,{context,page}))
      if(!controller.signal.aborted&&(!mine||session===seriesSession()))setResource({status:'ready',query,data,stats})
    }
    load().catch(error=>{if(!controller.signal.aborted&&(!mine||session===seriesSession()))setResource({status:'error',query,error})})
    return()=>controller.abort()
  },[location.search,attempt,session,authenticated,mine])
  useLayoutEffect(()=>{
    restoring.current=!pending.current&&!!discoveryPosition(location.key)
    if(!pending.current&&!restoring.current)window.scrollTo({top:0,behavior:'instant'})
    const save=()=>{if(!restoring.current)rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY})}
    const cancel=()=>{pending.current=null;restoring.current=false}
    const key=e=>{if(e.target===document.body&&['PageDown','PageUp','ArrowDown','ArrowUp','Home','End'].includes(e.key))cancel()}
    window.addEventListener('scroll',save,{passive:true});window.addEventListener('wheel',cancel,{passive:true});window.addEventListener('touchstart',cancel,{passive:true});window.addEventListener('keydown',key)
    return()=>{window.removeEventListener('scroll',save);window.removeEventListener('wheel',cancel);window.removeEventListener('touchstart',cancel);window.removeEventListener('keydown',key)}
  },[location.key])
  useLayoutEffect(()=>{
    if(state.status==='loading')return
    const savedView=discoveryPosition(location.key)
    if(restoring.current&&savedView?.expanded)for(const node of root.current.querySelectorAll('details[data-ranking-section]'))node.open=savedView.expanded.includes(node.dataset.rankingSection)
    const frame=requestAnimationFrame(()=>{
      const saved=discoveryPosition(location.key)
      if(restoring.current&&saved){window.scrollTo({top:saved.y,behavior:'instant'});if(saved.item)root.current.querySelector(`[data-work-id="${saved.item}"] a`)?.focus({preventScroll:true})}
      restoring.current=false
      if(pending.current?.query===location.search){const focus=pending.current.focus;pending.current=null;target.current?.scrollIntoView({block:'start',behavior:'instant'});if(focus)target.current?.focus({preventScroll:true})}
    })
    return()=>cancelAnimationFrame(frame)
  },[state.status,location.key,attempt])
  const go=next=>{
    const query=next.toString()?'?'+next.toString():''
    pending.current={query,focus:keyboard.current}
    if(query===location.search)retry(n=>n+1);else setParams(next)
  }
  const update=changes=>go(rankingNavigation(params,changes))
  const reload=()=>{const next=new URLSearchParams(params);next.delete('context');next.delete('page');go(next)}
  useEffect(()=>{
    if(!ready)return
    const controller=new AbortController();let dirty=false,busy=false,dead=false
    const hasDialog=()=>Boolean(root.current?.querySelector('dialog'))
    const refresh=()=>{
      if(hasDialog()){dirty=true;return}
      if(dead)return
      dirty=false
      if(params.has('page')||params.has('context'))reload()
      else{rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY});restoring.current=true;retry(n=>n+1)}
    }
    const check=async()=>{
      if(hasDialog()){dirty=true;return}
      if(busy||dead)return
      busy=true
      try{
        const response=(await api.get('rankings/status/',{signal:controller.signal,optionalAuth:true,connectionRetry:false})).data
        if(response?.version!=='public-rankings.d1.v1'||typeof response.snapshot!=='string'||!Number.isInteger(response.revision)||typeof response.as_of!=='string')throw new Error('来源状态格式已变化，请重新读取。')
        if(dead)return
        if(hasDialog()){dirty=true;return}
        if(response.snapshot!==data.source.snapshot||response.revision!==data.source.revision||response.as_of!==data.source.as_of){setNotice('来源资料已更新，已保留条件重新读取。');refresh()}
        else if(mine)refresh()
      }catch(error){if(hasDialog()){dirty=true;return}if(!dead&&!controller.signal.aborted)setResource({status:'error',query:location.search,error})}
      finally{busy=false}
    }
    const changed=()=>{if(mine)refresh()}
    const storage=e=>{if(e.key==='anime-dashboard:recommendation-invalidate:v1')changed()}
    const visible=()=>{if(document.visibilityState==='visible')check()}
    const observer=new MutationObserver(()=>{if(dirty&&!hasDialog())check()})
    observer.observe(root.current,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
    window.addEventListener('focus',check);document.addEventListener('visibilitychange',visible);window.addEventListener('recommendation-data-changed',changed);window.addEventListener('storage',storage)
    return()=>{dead=true;controller.abort();observer.disconnect();window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',visible);window.removeEventListener('recommendation-data-changed',changed);window.removeEventListener('storage',storage)}
  },[ready,location.search,attempt,session,mine])
  const reset=()=>go(new URLSearchParams())
  const turn=page=>{const next=new URLSearchParams(params);next.set('page',String(page));next.set('context',data.context);go(next)}
  const origin={pathname:'/rankings',search:location.search,key:location.key,index:window.history.state?.idx}
  const remember=e=>{const work=e.target.closest('[data-work-id]');if(work&&e.target.closest('a'))rememberDiscovery(location.key,{...discoveryPosition(location.key),y:window.scrollY,item:Number(work.dataset.workId)})}
  const error=state.error||parseError,status=error?.response?.status
  const failure=status===409?'资料版本已变化，请重新读取当前条件。':status===503?'榜单来源暂未就绪或正在更新。':status===429?'读取较频繁，请稍后重试。':error?.message||'资料暂未能读取。'
  const s=stats?.statistics
  return <main className="rankings-page" ref={root} data-query={location.search} data-ready={ready} onClickCapture={remember} onToggleCapture={()=>rememberDiscovery(location.key,{...discoveryPosition(location.key),expanded:[...root.current.querySelectorAll('details[data-ranking-section][open]')].map(node=>node.dataset.rankingSection)})} onPointerDownCapture={()=>{keyboard.current=false}} onKeyDownCapture={()=>{keyboard.current=true}}>
    <nav className="public-explore-nav" aria-label="动画探索入口"><Link to="/discover">动画目录</Link><Link to="/season">本季与放送</Link><Link to="/rankings" aria-current="page">榜单与数据</Link></nav>
    <header className="workspace-title"><h1>榜单与数据</h1><Link to="/discover">动画目录 ↗</Link></header>
    <div className="rankings-tabs" aria-label="榜单视图">{Object.entries(RANKING_VIEWS).map(([key,label])=><button type="button" key={key} aria-pressed={view===key} onClick={()=>update({view:key})}>{label}</button>)}</div>
    {selection&&<section className={`rankings-controls${filtersOpen?' is-expanded':''}`} aria-label="榜单筛选条件">
      <label>地区<select aria-label="地区" value={selection.region} onChange={e=>update({region:e.target.value})}>{(data?.filters.regions||[...new Set(['日本',selection.region,'any','unknown'])]).map(value=><option key={value} value={value}>{value==='any'?'不限地区':value==='unknown'?'地区待补':value}</option>)}</select></label>
      <label className="workspace-advanced-control">首播年份<input aria-label="首播年份" key={selection.year} type="number" placeholder="不限年份" min="1000" max="9999" defaultValue={selection.year} onBlur={e=>{if(e.target.value===''||e.target.validity.valid&&/^[1-9][0-9]{3}$/.test(e.target.value))update({year:e.target.value})}} onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}/></label>
      <label className="workspace-advanced-control">首播季度<select aria-label="首播季度" disabled={!selection.year} value={selection.quarter} onChange={e=>update({quarter:e.target.value})}><option value="">不限季度</option>{[[1,'冬季'],[4,'春季'],[7,'夏季'],[10,'秋季']].map(([q,name])=><option key={q} value={q}>{name} / {q}月起</option>)}</select></label>
      <label className="workspace-advanced-control">作品类型<select aria-label="作品类型" value={selection.type} onChange={e=>update({type:e.target.value})}><option value="">TV / WEB / OVA / 剧场版</option>{['TV','WEB','OVA','剧场版'].map(t=><option key={t}>{t}</option>)}</select></label>
      <label>题材<select aria-label="题材" value={selection.tag} onChange={e=>update({tag:e.target.value})}><option value="">不限题材</option>{(data?.filters.tags||(selection.tag?[selection.tag]:[])).map(t=><option key={t}>{t}</option>)}</select></label>
      {view==='data'&&<label className="workspace-advanced-control">榜单条件参照<select aria-label="榜单条件参照" value={selection.board} onChange={e=>update({board:e.target.value})}>{['merit','score','follow'].map(b=><option key={b} value={b}>{RANKING_VIEWS[b]}</option>)}</select></label>}
      <label className="workspace-advanced-control">评分人数<select aria-label="评分人数" disabled={selection.board==='follow'||view==='data'&&selection.sample==='all'} value={selection.min_votes} onChange={e=>update({min_votes:e.target.value})}>{selection.board==='follow'?<option value="0">关注榜不设评分门槛</option>:[100,500,1000,5000].map(n=><option key={n} value={n}>至少 {n.toLocaleString()} 人</option>)}</select></label>
      {view==='data'&&<><label className="workspace-advanced-control">统计样本<select aria-label="统计样本" value={selection.sample} onChange={e=>update({sample:e.target.value})}><option value="all">全部匹配作品</option><option value="eligible">符合参照榜单条件</option></select></label><label className="workspace-advanced-control">首播范围<select aria-label="首播范围" value={selection.release} onChange={e=>update({release:e.target.value})}><option value="released">首播日期范围已到</option><option value="all">不限首播状态</option></select></label></>}
      {view!=='data'&&<label>私人观看范围<select aria-label="私人观看范围" value={mine} onChange={e=>update({mine:e.target.value})}>{Object.entries(RANKING_SCOPES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
      <button type="button" aria-expanded={filtersOpen} onClick={()=>setFiltersOpen(v=>!v)}>更多筛选 {filtersOpen?'−':'＋'}</button><button type="button" onClick={reset}>恢复默认</button>
    </section>}
    <p className="rankings-private-note workspace-note">{view==='data'?'统计始终使用公共样本；私人观看范围只筛选榜单。':'私人筛选仅采用已核对身份的手账记录；保留公共名次，不重排或从百名之外补位。'}</p>
    {notice&&<p className="rankings-update-notice" role="status">{notice}</p>}
    <details className="rankings-rules" data-ranking-section="rules"><summary>浏览规则与排序口径</summary><p>口碑榜以 100 人、7 分为先验平滑排序；评分榜按来源原始评分排序，同分按评分人数、再按作品 ID。关注榜按想看、看过、在看、搁置、抛弃的累计收藏状态总量排序，同量按作品 ID，并非实时热度。展示分数均为来源原始评分。</p><p>榜单只列首播日期范围已到的正式作品，日期已到不代表完结。Top 100 是当前筛选范围内名次，并非 Bangumi 官方排名；系列中的不同条目分别计算。数据探索按首播时间从早到晚排列，日期不明放在最后。</p></details>
    <div className="rankings-results-heading" ref={target} tabIndex={-1} aria-label="榜单查找结果"><h2>{RANKING_VIEWS[view]}{view!=='data'&&' · TOP 100'}</h2><span role="status" aria-live="polite">{ready?`${data.count.toLocaleString()} 部${mine?` / 公共前 ${data.public_count} 名`:view==='data'?'匹配样本':''} · 第 ${data.page} / ${data.pages} 页`:state.status==='loading'?'正在核对来源…':'资料未能读取'}</span><button type="button" onClick={()=>{root.current.querySelector('.rankings-controls')?.scrollIntoView({block:'start',behavior:'instant'});root.current.querySelector('.rankings-controls select')?.focus({preventScroll:true})}}>调整筛选 ↑</button></div>
    <section className="rankings-results-panel" aria-label="榜单与样本作品">
      {state.status==='loading'&&<p className="rankings-message" role="status">正在翻开榜单与数据…</p>}
      {state.status==='login'&&<div className="rankings-message"><h3>登录后，按自己的手账筛选。</h3><p>登录会返回当前榜单条件，不会自动加入想看或创建计划。</p><Link to="/login" state={{from:location}}>登录后继续 ↗</Link><button type="button" onClick={()=>update({mine:''})}>浏览公共榜单</button></div>}
      {state.status==='error'&&<div className="rankings-message" role="alert"><h3>{status===401?'登录状态已失效，请重新登录。':failure}</h3>{status===401&&<Link to="/login" state={{from:location}}>重新登录 ↗</Link>}<p>重新读取会保留筛选条件；也可以恢复默认继续浏览。</p><button type="button" onClick={reload}>重新读取当前条件</button><button type="button" onClick={reset}>恢复默认</button></div>}
      {ready&&<>
        <aside className="rankings-source"><button className="rankings-source-reload" type="button" onClick={reload}>核对最新来源 ↻</button><strong>来源归档 · {rankingTime(data.source.archive_at)}（北京时间）</strong><span>榜单计算：{rankingTime(data.source.computed_at)} · 浏览口径日期：{data.source.as_of}</span><p>当前来源资料，非实时数据。匹配 {data.matching_count.toLocaleString()} 部，其中 {data.eligible_count.toLocaleString()} 部符合{RANKING_VIEWS[selection.board]}条件。{view==='data'?'统计覆盖所选完整样本，不限当前页或 Top 100。':data.truncated?'当前展示前 100 名。':'当前展示全部符合条件的名次。'}</p><details data-ranking-section="source"><summary>来源版本与收录覆盖</summary><p>{data.source.archive_name}</p><code>{data.source.snapshot}</code><p>全目录公开条目 {data.catalog_coverage.public_count?.toLocaleString()}；评分资料缺失 {data.catalog_coverage.rating_missing||0}、待核对 {data.catalog_coverage.rating_unverified||0}。覆盖数字针对全目录，与当前筛选样本分别统计。</p></details></aside>
        {s&&<section className="rankings-statistics" aria-label="完整样本分布"><div className="ranking-sample"><h3>{s.sample_count.toLocaleString()} 部 · 完整样本</h3><p>首播年份待补 {s.year_unknown} · 题材待补 {s.topics_unknown} · 地区待补 {s.region_unknown} · 关注资料待补 {s.collection_unknown}</p><p>已选：{selection.year||'不限年份'} / {selection.tag||'不限题材'} / {selection.score_band?(SCORE_LABELS[selection.score_band]||`${selection.score_band} 分`):'不限评分区间'}{selection.sample==='eligible'?` / ${RANKING_VIEWS[selection.board]}条件`:' / 不应用评分人数门槛'}</p><button type="button" onClick={()=>update({year:'',quarter:'',tag:'',score_band:''})}>清除图表条件</button></div>
          <Distribution title="题材分布" rows={s.topics.slice(0,8)} label={r=>r.tag} onSelect={r=>update({tag:r.tag})} note={`一部作品可有多个题材；占比基数为 ${s.topic_denominator} 部，各题材数量不能相加作为作品总数。`}/>
          {s.topics.length>8&&<details className="ranking-more" data-ranking-section="topics"><summary>查看其余 {s.topics.length-8} 个题材</summary><Distribution title="其余题材" rows={s.topics.slice(8)} label={r=>r.tag} onSelect={r=>update({tag:r.tag})}/></details>}
          <Distribution title="来源评分分布" rows={s.scores} label={r=>SCORE_LABELS[r.key]||`${r.key} 分${r.key==='9-10'?'（含 10）':''}`} onSelect={r=>update({score_band:r.key})} note="区间含左端、不含右端，最后一档包含 10 分。未形成有效评分、资料缺失和待核对分别列出。"/>
          <details className="ranking-more" data-ranking-section="years"><summary>首播年份分布 · {s.years.length} 个年份</summary><Distribution title="按首播年份查看" rows={s.years} label={r=>String(r.year)} onSelect={r=>update({year:r.year,quarter:''})} note={`日期按首播归属；另有 ${s.year_unknown} 部年份待补。`}/></details>
          <details className="ranking-more" data-ranking-section="counts"><summary>年代与评分人数分布</summary><Distribution title="年代分布" rows={s.decades} label={r=>`${r.from}—${r.to}`} note="年代为概览，可在年份分布中选择具体年份。"/><Distribution title="评分人数分布" rows={s.rating_counts} label={r=>r.key==='unknown'?'人数资料待补':`${r.key} 人`} note="人数区间仅用于说明样本规模；不代表质量。"/></details>
        </section>}
        {data.results.length?<DiscoveryJournalProvider items={data.results}><div className="ranking-list">{data.results.map(item=><article className="ranking-row" key={item.bangumi_id} data-work-id={item.bangumi_id}>
          {item.rank!==null&&<div className="ranking-ordinal" aria-label={`当前范围第 ${item.rank} 名`}>{String(item.rank).padStart(2,'0')}</div>}
          <Link className="ranking-cover" to={item.href} state={{discoveryReturn:origin}} aria-label={`查看${item.title}的作品资料`}><DiscoveryPoster item={item}/></Link>
          <div className="ranking-copy"><span>{item.release||item.season||'首播日期待补'} · {item.type||'类型待补'}</span><h3><Link to={item.href} state={{discoveryReturn:origin}}>{item.title}</Link></h3><p>{item.tags.slice(0,4).join(' / ')||'题材待补'}</p><DiscoveryRating item={item}/>{item.metric_status.rating!=='verified'&&<p>{item.metric_status.rating==='unverified'?'评分资料待核对':'评分资料缺失'}</p>}{(selection.board==='follow'||view==='data')&&<p className="ranking-interest">累计收藏状态总量 <strong>{item.collection_count===null?'待补':item.collection_count.toLocaleString()}</strong>{item.metric_status.collection==='unverified'?' · 待核对':''}</p>}<div className="ranking-actions"><Link to={item.href} state={{discoveryReturn:origin}}>查看资料 ↗</Link><DiscoveryJournalAction item={item} secondary compact/></div></div>
        </article>)}</div></DiscoveryJournalProvider>:<div className="rankings-message"><h3>这些条件下暂没有匹配作品。</h3><p>可以减少筛选条件，或在数据探索中查看完整匹配样本。</p>{view!=='data'&&<button type="button" onClick={()=>update({view:'data'})}>查看数据探索</button>}</div>}
        <nav className="ranking-pagination" aria-label="榜单分页"><button type="button" disabled={data.page<=1} onClick={()=>turn(data.page-1)}>← 上一页</button><span>{data.page} / {data.pages}</span><button type="button" disabled={data.page>=data.pages} onClick={()=>turn(data.page+1)}>下一页 →</button></nav>
      </>}
    </section><BackToTop theme="memphis"/>
  </main>
}
