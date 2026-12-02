import test from 'node:test'
import assert from 'node:assert/strict'
import { loginDestination } from '../src/utils/publicNavigation.js'

test('login restores the complete internal destination without modifying history state', () => {
  const from = { pathname: '/recommendations/similar', search: '?seed=123&view=list', hash: '#results', state: { journalRecord: 41 } }
  const before = structuredClone(from)
  assert.deepEqual(loginDestination(from), { pathname: from.pathname, search: from.search, hash: from.hash })
  assert.deepEqual(from, before)
})

test('external, malformed and recursive login destinations fall back to the private journal', () => {
  for (const pathname of [undefined, null, '', 'https://outside.test/', '//outside.test', '/\\outside.test', '/bad\npath', '/dashboard?next=x', '/dashboard#x', '/login', '/login/', '/admin-login']) {
    assert.deepEqual(loginDestination({ pathname, search: '?x=1', hash: '#x' }), { pathname: '/dashboard', search: '', hash: '' })
  }
  assert.equal(loginDestination(null).pathname, '/dashboard')
})

test('invalid query and hash fragments cannot change the destination route', () => {
  assert.deepEqual(loginDestination({ pathname: '/dashboard', search: '//outside.test', hash: '?outside' }), { pathname: '/dashboard', search: '', hash: '' })
  assert.deepEqual(loginDestination({ pathname: '/dashboard', search: '?x=\r\n', hash: '#\u0000' }), { pathname: '/dashboard', search: '', hash: '' })
})
