import test from 'node:test'
import assert from 'node:assert/strict'
import { rankingOptions,rankingQuery,rankingNavigation,validateRankings } from '../src/utils/rankings.js'
import { discoveryReturn } from '../src/utils/discovery.js'
const parse=s=>rankingOptions(new URLSearchParams(s))
test('ranking defaults and query replay preserve complete cohort intent',()=>{
  const {options}=parse('')
  assert.equal(options.sample,'eligible');assert.equal(options.min_votes,100)
  assert.deepEqual(parse(rankingQuery(options)).options,options)
  assert.equal(parse('view=data').options.sample,'all')
  assert.equal(parse('view=follow').options.min_votes,0)
})
test('board switches reset incompatible votes and data-only conditions',()=>{
  const current=new URLSearchParams('view=data&board=score&min_votes=1000&score_band=8-9&sample=all&release=all&page=2&context=old')
  const follow=rankingNavigation(current,{view:'follow'})
  assert.equal(parse(follow.toString()).options.min_votes,0);assert(!follow.has('context'));assert(!follow.has('score_band'))
  const score=rankingNavigation(follow,{view:'score'})
  assert.equal(parse(score.toString()).options.min_votes,100)
  const data=rankingNavigation(follow,{view:'data'})
  assert.equal(parse(data.toString()).options.board,'follow')
})
test('invalid saved query and unsigned pages fail closed',()=>{
  for(const query of ['view=bad','view=follow&min_votes=100','year=2026&quarter=2','quarter=4','page=2','page=1.5','view=score&sample=all','view=score&board=follow','region=日本&region=any','owner_id=1','view=data&score_band=invalid'])assert.throws(()=>parse(query),query)
  assert.equal(parse('view=data&year=2026&quarter=4').options.quarter,'4')
  assert(!rankingNavigation(new URLSearchParams('year=2026&quarter=4'),{year:''}).has('quarter'))
})
test('detail returns only to approved public workspaces',()=>{
  assert.equal(discoveryReturn({pathname:'/rankings',search:'?view=data&tag=音乐'}),'/rankings?view=data&tag=音乐')
  assert.equal(discoveryReturn({pathname:'https://evil.test',search:''}),'/discover')
})
test('format validation rejects inconsistent full sample and public policy',()=>{
  const {options}=parse('view=data')
  const base={version:'public-rankings.d1.v1',kind:'stats',options,context:'signed',source:{snapshot:'a'.repeat(64),revision:1,live:false,archive_at:'2026-12-01T00:00:00Z',computed_at:'2026-12-05T00:00:00Z',archive_name:'archive.zip'},policy:{official_rank:false,private_data_used:false,realtime_heat:false},matching_count:2,eligible_count:1,filters:{tags:[],types:[],regions:[],min_votes:[]},statistics:{sample_count:2,topic_denominator:2,topics_overlap:true,years:[{year:2020,count:2}],decades:[],topics:[],scores:[{key:'8-9',count:2}],rating_counts:[{key:'100-499',count:2}]}}
  base.source.as_of='2026-12-05';base.catalog_coverage={public_count:2}
  Object.assign(base.statistics,{year_unknown:0,topics_unknown:2,region_unknown:0,collection_unknown:0,decades:[{from:2020,to:2029,count:2}]})
  assert.equal(validateRankings(base,'stats',options),base)
  const bad=structuredClone(base);bad.statistics.sample_count=1;assert.throws(()=>validateRankings(bad,'stats',options))
  const privateData=structuredClone(base);privateData.policy.private_data_used=true;assert.throws(()=>validateRankings(privateData,'stats',options))
})
