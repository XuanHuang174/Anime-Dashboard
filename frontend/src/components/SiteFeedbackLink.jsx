import {Link,useLocation} from 'react-router-dom'
import {feedbackModule} from '../utils/siteFeedback.js'
export default function SiteFeedbackLink({item,children,className=''}){
  const location=useLocation()
  return <Link to="/feedback" className={className} state={{feedbackContext:{module:feedbackModule(location.pathname),bangumi_id:item?.bangumi_id||null,category:item?.bangumi_id?'data':'issue'}}}>{children||'反馈与建议'}</Link>
}
