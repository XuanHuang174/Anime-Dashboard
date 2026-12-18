import {Component} from 'react'

// Measure at commit time, not when a slow request starts. Keep the reader's
// latest position, and never fight navigation, filter or pagination changes.
export default class ReadingAnchor extends Component {
  getSnapshotBeforeUpdate(prev){
    const {root,query,data}=this.props
    if(!data||!prev.data||prev.data===data||prev.query!==query||!root.current)return null
    const rows=[...root.current.querySelectorAll('[data-work-id]')]
    const i=rows.findIndex(el=>el.getBoundingClientRect().bottom>110)
    if(i<0||rows[i].getBoundingClientRect().top>innerHeight/2)return null
    const top=rows[i].getBoundingClientRect().top
    return {top,keys:[rows[i],rows[i+1],rows[i-1]].filter(Boolean).map(identity),
      day:rows[i].closest('[data-airing-day]')?.dataset.airingDay}
  }
  componentDidUpdate(prev,state,anchor){
    const root=this.props.root.current
    if(!root||!anchor)return
    const rows=[...root.querySelectorAll('[data-work-id]')]
    const row=anchor.keys.map(key=>rows.find(el=>identity(el)===key)).find(Boolean)||
      (anchor.day&&[...root.querySelectorAll('[data-airing-day]')].find(el=>el.dataset.airingDay===anchor.day))
    if(row)window.scrollBy({top:row.getBoundingClientRect().top-anchor.top,behavior:'instant'})
  }
  render(){return null}
}
function identity(el){return el.dataset.workId+':'+(el.dataset.episode||'')}
