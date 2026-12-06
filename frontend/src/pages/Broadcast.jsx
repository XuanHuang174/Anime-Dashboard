import {Link,useSearchParams} from 'react-router-dom'
import PublicExploreNav from '../components/PublicExploreNav.jsx'
import AiringWorkspace from '../components/AiringSchedule.jsx'
import BackToTop from '../components/BackToTop.jsx'
import {airingOptions} from '../utils/airing.js'
import '../styles/season.css'
export default function Broadcast(){const[params]=useSearchParams(),date=airingOptions(params).date;const season=new URLSearchParams({year:date.slice(0,4),quarter:String(Math.floor((Number(date.slice(5,7))-1)/3)*3+1)});for(const key of ['tag','type'])if(params.has(key))season.set(key,params.get(key));return <main className="season-page broadcast-page"><PublicExploreNav/><div className="broadcast-heading"><header className="workspace-title"><h1>本季与放送</h1><Link to="/discover?scope=all">完整动画目录 ↗</Link></header><nav className="season-tabs" aria-label="浏览视图"><Link className="airing-season-link" to={`/season?${season}`}>本季选片</Link><button type="button" aria-pressed="true">本周放送</button></nav></div><AiringWorkspace/><BackToTop theme="memphis"/></main>}
