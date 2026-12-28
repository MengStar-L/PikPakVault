import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { canWatch } from '../src/cinemaModel.ts'
import { rememberDAV, clearDAV, davLoginNeeded } from '../src/webdav.ts'

test('直连密码与地址和账号绑定，退出清空', () => {
  const root = 'https://nas.test/番剧/'
  const data = { webdav: { root, username: 'viewer' } }
  assert.equal(davLoginNeeded(data), true)
  rememberDAV(new URL(root).href, 'viewer', 'test-password')
  assert.equal(davLoginNeeded(data), false)
  assert.equal(davLoginNeeded({ webdav: { root: 'https://other.test/番剧/', username: 'viewer' } }), true)
  assert.equal(davLoginNeeded({ webdav: { root, username: 'other' } }), true)
  clearDAV()
  assert.equal(davLoginNeeded(data), true)
  assert.equal(canWatch({ webdav: true, state: 'missing' }), true)
  assert.equal(canWatch({ webdav: false, state: 'missing' }), false)
  assert.equal(canWatch({ webdav: true, transfer: {} }), false)
})

const worker = readFileSync(new URL('../public/vault-dav.js', import.meta.url), 'utf8')
const origin = 'https://vault.test'
const file = 'https://nas.test/path/movie.mp4'
const key = '12345678-1234-1234-1234-123456789012'
function runtime(fetch) {
  const callbacks = {}
  const self = {
    location: { origin },
    clients: { get: async () => ({
      url: origin + '/cinema',
      postMessage({ticket}, [port]) {
        assert.equal(ticket, key)
        port.postMessage({ url: file, size: 10000000000, authorization: 'Basic mock', mime: 'video/mp4' })
      },
    }) },
    addEventListener(type, callback) { callbacks[type] = callback },
  }
  runInNewContext(worker, {self, fetch, URL, Headers, MessageChannel, Response, AbortController, AbortSignal, setTimeout, clearTimeout})
  return function play(path, range) {
    let response = null
    callbacks.fetch({
      request: new Request(origin + path, {headers: range ? { Range: range } : {}}),
      clientId: 'test',
      respondWith(p) { response = p },
    })
    return response
  }
}

test('拖动到大文件尾部，直接向内部地址请求指定分段', async () => {
  let count = 0
  const play = runtime(async (url, opts) => {
    count++
    assert.equal(url, file)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers.get('Authorization'), 'Basic mock')
    assert.equal(opts.headers.get('Range'), 'bytes=9999999997-')
    return new Response('abc', { status: 206, headers: {
      'Content-Type': 'video/mp4', 'Content-Range':'bytes 9999999997-9999999999/10000000000',
      'Content-Length':'3', 'X-Private': 'ignored',
    }})
  })
  assert.equal(play('/api/v1/files/a/content'), null)
  const result = await play('/__vault_dav/' + key, 'bytes=9999999997-')
  assert.equal(result.status, 206)
  assert.equal(result.headers.get('X-Private'), null)
  assert.equal(result.headers.get('Content-Range'), 'bytes 9999999997-9999999999/10000000000')
  assert.equal(await result.text(), 'abc')
  assert.equal(count, 1)
})

test('忽略分段、错误大小、登录页面和离线均报告失败', async () => {
  for (const response of [
    () => new Response(null, { status: 200 }),
    () => new Response(null, { status: 206, headers: { 'Content-Range': 'bytes 0-1/98' } }),
    () => new Response(null, { status: 206, headers: { 'Content-Range': 'bytes 0-1/10000000000', 'Content-Type': 'text/html' } }),
    () => { throw Error('offline') },
  ]) {
    const result = await runtime(response)('/__vault_dav/' + key, 'bytes=0-1')
    assert.equal(result.status, 502)
  }
})
