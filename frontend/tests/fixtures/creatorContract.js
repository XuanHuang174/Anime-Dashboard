import {creditsCommon,creditsEntity} from './creditsContract.js'
export const creatorFollow=(id=201,kind='studio')=>({kind,person_id:id,note:'我的私人备注',pinned:false,created_at:'2026-11-01T10:00:00Z',updated_at:'2026-11-01T10:00:00Z'})
export function creatorWorkspace(kind='studio',id=201,scope='safe') {
  return {...creditsCommon('entity',scope),contract_version:'creators.workspace.v1',entity:creditsEntity(kind,id,26),
    profile:{status:'available',name:kind==='studio'?'合成制作公司 · 星河':'合成声优 · 白羽',aliases:['Synthetic Creator'],careers:[kind==='studio'?'producer':'seiyu'],biography:'本机合成简介。\n<script>仅作为文本显示</script>',image_url:null,source_reference:`https://bgm.tv/person/${id}`,source_at:'2026-11-30T10:00:00Z',revision:1},
    follow_revision:0,follow:null,statistics:{total:26,recorded:4,completed:2,watching:1,plan:1,on_hold:0,rated_completed:2,average_score:8.8,detail:'仅统计当前范围、已确认身份的作品，不代表完整观看经历。'}}
}
export function creatorFollows(rows=[{...creatorFollow(),public_profile:{name:'合成公司',image_url:null}}],query={page:1},scope='safe',revision=0,total=rows.length) {
  return {...creditsCommon('entity',scope),contract_version:'creators.follows.workspace.v1',revision,count:rows.length,total,page:query.page||1,page_size:20,results:rows.slice(((query.page||1)-1)*20,(query.page||1)*20)}
}
