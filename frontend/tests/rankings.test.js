import test from 'node:test'
import assert from 'node:assert/strict'
import { publicRankingPath,rankingOptions,rankingQuery,rankingNavigation,validateRankings } from '../src/utils/rankings.js'
import { discoveryReturn } from '../src/utils/discovery.js'
const parse=s=>rankingOptions(new URLSearchParams(s))

test('data defaults to overview while signed legacy pages retain work browsing',()=>{
  assert.equal(parse('view=data').mode,'overview')
  assert.equal(parse('view=data').options.sort,'merit')
  assert.equal(parse('view=data&page=2&context=signed').mode,'works')
  assert.throws(()=>parse('view=data&data_mode=overview&page=2&context=signed'))
  assert.throws(()=>parse('view=merit&sort=oldest'))
  for(const sort of ['merit','popular','oldest','newest'])assert.equal(parse(`view=data&data_mode=works&sort=${sort}`).options.sort,sort)
  const next=rankingNavigation(new URLSearchParams('view=data&data_mode=works&page=2&context=signed'),{sort:'oldest'})
  assert(!next.has('page'));assert(!next.has('context'));assert.equal(parse(next.toString()).mode,'works')
})

test('overview rejects narrowed statistics, low vote representatives, duplicates and private policy',()=>{
  const {options}=parse('view=data')
  const item=id=>({bangumi_id:id,rank:null,title:'work',original:'work',season:'2020-01',type:'TV',cover:'',href:`/discover/${id}`,tags:[],score:8,rating_count:100,collection_count:20,metric_status:{rating:'verified',collection:'verified'}})
  const data={version:'public-rankings.d1.v1',kind:'overview',options,context:'signed',source:{snapshot:'a'.repeat(64),revision:1,live:false,archive_at:'2026-12-01T00:00:00Z',computed_at:'2026-12-05T00:00:00Z',archive_name:'archive.zip',as_of:'2026-12-05'},catalog_coverage:{public_count:10},policy:{official_rank:false,private_data_used:false,realtime_heat:false},matching_count:10,eligible_count:4,filters:{tags:[],types:[],regions:[],min_votes:[]},statistics:{sample_count:10,topic_denominator:10,topics_overlap:true,years:[{year:2020,count:10}],decades:[{from:2020,count:10}],topics:[],scores:[{key:'8-9',count:10}],rating_counts:[{key:'100-499',count:10}],year_unknown:0,topics_unknown:10,region_unknown:0,collection_unknown:0},representative_count:4,representative_policy:{minimum_votes:100,order:'merit',released_only:true,limit:4},results:[1,2,3,4].map(item)}
  assert.equal(validateRankings(data,'overview',options),data)
  for(const mutate of [d=>d.statistics.sample_count=4,d=>d.results[0].rating_count=99,d=>d.results[1]=d.results[0],d=>d.policy.private_data_used=true,d=>d.representative_policy.released_only=false,d=>d.representative_count=11]){
    const bad=structuredClone(data);mutate(bad);assert.throws(()=>validateRankings(bad,'overview',options))
  }
})
test('ranking defaults and query replay preserve complete cohort intent',()=>{
  const {options}=parse('')
  assert.equal(options.sample,'eligible');assert.equal(options.min_votes,100)
  assert.deepEqual(parse(rankingQuery(options)).options,options)
  assert.equal(parse('view=data').options.sample,'all')
  assert.equal(parse('view=follow').options.min_votes,0)
})
test('applying a reference board and vote threshold together respects the draft',()=>{
  const current=new URLSearchParams('view=data&board=follow&min_votes=0&sample=eligible')
  const next=rankingNavigation(current,{board:'score',min_votes:1000})
  assert.equal(rankingOptions(next).options.min_votes,1000)
  assert.equal(rankingOptions(rankingNavigation(next,{board:'follow',min_votes:500})).options.min_votes,0)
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
test('private intent is explicit, never sent to public statistics, and switches reset proofs',()=>{
  assert.equal(parse('mine=hide_completed').mine,'hide_completed')
  assert.throws(()=>parse('view=data&mine=plan'))
  assert.throws(()=>parse('mine=other'))
  const current=new URLSearchParams('mine=plan&page=2&context=private')
  const next=rankingNavigation(current,{view:'data'})
  assert(!next.has('mine'));assert(!next.has('context'));assert.equal(parse(next.toString()).options.sample,'all')
  assert(!rankingQuery(parse('mine=plan').options).includes('mine'))
})
test('private lists retain public rank holes and require the exact current owner',()=>{
  const {options}=parse('mine=plan')
  const item=(id,rank)=>({bangumi_id:id,rank,title:'work',original:'original',season:'2020-01',type:'TV',cover:'',href:`/discover/${id}`,tags:[],score:8,rating_count:100,collection_count:20,metric_status:{rating:'verified',collection:'verified'}})
  const data={version:'public-rankings.d1.v1',kind:'list',options,context:'signed',source:{snapshot:'a'.repeat(64),revision:1,live:false,archive_at:'2026-12-01T00:00:00Z',computed_at:'2026-12-05T00:00:00Z',archive_name:'archive.zip',as_of:'2026-12-05'},catalog_coverage:{public_count:120},policy:{official_rank:false,private_data_used:true,realtime_heat:false},matching_count:120,eligible_count:120,filters:{tags:[],types:[],regions:[],min_votes:[]},owner_id:7,journal_scope:'plan',journal_version:'owner-rankings.d3.v1',public_count:100,count:2,page:1,pages:1,page_size:20,results:[item(2,2),item(8,38)]}
  assert.equal(validateRankings(data,'list',options,1,{mine:'plan',session:'subject:7'}),data)
  assert.throws(()=>validateRankings(data,'list',options,1,{mine:'plan',session:'subject:8'}))
  assert.throws(()=>validateRankings(data,'list',options))
  const outOfTop=structuredClone(data);outOfTop.results[1].rank=101
  assert.throws(()=>validateRankings(outOfTop,'list',options,1,{mine:'plan',session:'subject:7'}))
  const duplicate=structuredClone(data);duplicate.results[1].rank=2
  assert.throws(()=>validateRankings(duplicate,'list',options,1,{mine:'plan',session:'subject:7'}))
})

test('公共链接只保留公共条件并从第一页开始',()=>{
  for(const query of ['view=score&mine=completed&year=2025&quarter=4&tag=日常','view=data&board=follow&min_votes=0&sort=newest&score_band=7-8','view=follow&mine=active']){
    const intent=parse(query+'&page=2&context=private-signature')
    const path=publicRankingPath(intent)
    assert.doesNotMatch(path,/mine|page|context|private-signature|owner/)
    assert.deepEqual(parse(path.split('?')[1]),{...intent,mine:'',page:1,context:''})
  }
})
