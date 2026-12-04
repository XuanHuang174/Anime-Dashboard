import test from 'node:test'
import assert from 'node:assert/strict'
import { recordPublicLocation, publicReturnTarget, savePublicPosition, publicPosition, writePublicValue, readPublicValue } from '../src/utils/publicReturn.js'
import { concealPublicNavigation } from '../src/utils/publicDetailNavigation.js'

test('return follows actual internal entry through queries, keeping reading controls and position',()=>{
 recordPublicLocation({key:'a',pathname:'/shared/XHcode',search:'?view=list',hash:'#works',index:1})
 savePublicPosition('a',720);writePublicValue('a','tag','日常')
 recordPublicLocation({key:'b',pathname:'/featured',search:'',hash:'',index:2})
 recordPublicLocation({key:'c',pathname:'/featured',search:'?entry=4',hash:'',index:3})
 assert.deepEqual(publicReturnTarget('c'),{path:'/shared/XHcode?view=list#works',label:'返回上一页',delta:-2})
 assert.equal(publicPosition('a').y,720);assert.equal(readPublicValue('a','tag'),'日常')
 recordPublicLocation({key:'a',pathname:'/shared/XHcode',search:'?view=list',hash:'#works',index:1})
 assert.equal(publicPosition('a').y,720)
})
test('direct links and authentication routes never become a recursive or external return',()=>{
 assert.equal(publicReturnTarget('unknown').path,'/')
 recordPublicLocation({key:'login',pathname:'/login',search:'',hash:'',index:4})
 recordPublicLocation({key:'direct',pathname:'/universe',search:'',hash:'',index:5})
 assert.equal(publicReturnTarget('direct').path,'/')
})
test('navigation concealment has balanced nested leases, preserves layout styles and releases once',()=>{
 const attrs=new Map();const nav={inert:false,style:{position:'sticky',top:0},getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)}
 const document={querySelector:()=>nav}
 const a=concealPublicNavigation(document),b=concealPublicNavigation(document)
 assert.equal(nav.inert,true);assert.equal(attrs.get('data-detail-concealed'),'true')
 assert.deepEqual(nav.style,{position:'sticky',top:0});a();a();assert.equal(nav.inert,true)
 b();assert.equal(nav.inert,false);assert.equal(attrs.has('data-detail-concealed'),false)
 assert.doesNotThrow(()=>concealPublicNavigation({querySelector:()=>null})())
})
