import {creditsCommon} from './creditsContract.js'
export const activityPreferences=(revision=0,enabled=false)=>({contract_version:'creators.activity.preferences.v1',revision,notifications_enabled:enabled})
export const activityRow=id=>({id,kind:'studio',person_id:201,person_name:'合成制作公司 · 星河',bangumi_id:1000+id,title:`新增参与资料 ${id}`,release_period:'2026-12',published_at:'2026-12-01T12:00:00Z',is_read:false})
export function creatorActivity(rows=[],query={},scope='safe',revision=0,enabled=false){
  const server_time=Math.floor(Date.now()/1000)
  return {...creditsCommon('entity',scope),contract_version:'creators.activity.v1',page:query.page||1,page_size:20,count:rows.length,unread_count:rows.filter(r=>!r.is_read).length,truncated:false,window_days:90,limit:1000,
    conditions:{kind:query.kind||'all',status:query.status||'all'},snapshot:`synthetic-activity:${revision}`,server_time,expires_at:server_time+600,
    preferences:activityPreferences(revision,enabled),results:rows.slice(((query.page||1)-1)*20,(query.page||1)*20)}
}
