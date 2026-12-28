import type { MediaData } from './api'

export type DavConfig = {
  enabled: boolean
  url: string
  direct: string
  username: string
  password?: string
}
export const emptyDAV: DavConfig = { enabled: false, url: '', direct: '', username: '' }
export const davEndpoint = (id: string) => '/cinema/folders/' + encodeURIComponent(id) + '/webdav'

// Only keep the direct-play login in this page. It never enters local storage,
// React Query, a media URL or a request to the Vault server.
const logins = new Map<string, string>()
const key = (root: string, username: string) => {
  const u = new URL(root)
  return JSON.stringify([u.origin, decodeURIComponent(u.pathname).replace(/\/+$/, ''), username])
}
export function clearDAV() {
  logins.clear()
}
export function rememberDAV(root: string, username: string, password: string) {
  const bytes = new TextEncoder().encode(username + ':' + password)
  logins.set(key(root, username), 'Basic ' + btoa(String.fromCharCode(...bytes)))
}
export function davLoginNeeded(data: MediaData) {
  const dav = data.webdav
  return !!(dav?.username && !logins.has(key(dav.root, dav.username)))
}

// Do not put up a password dialog when the viewer is away from home. A 401
// still proves reachability even when the router omits CORS on error pages.
export async function reachableDAV(data: MediaData, signal: AbortSignal) {
  if (!window.isSecureContext || !navigator.serviceWorker || !AbortSignal.any) throw Error('请使用 HTTPS 打开 Vault')
  await fetch(data.options[0].url, {
    method: 'HEAD', mode: 'no-cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  })
}

async function activateWorker() {
  if (!window.isSecureContext || !navigator.serviceWorker || !AbortSignal.any) throw Error('当前浏览器不支持直连，请使用 HTTPS 打开网页')
  const sw = navigator.serviceWorker
  const loaded = () => sw.controller?.scriptURL === new URL('/vault-dav.js', location.origin).href
  await sw.register('/vault-dav.js', { scope: '/', updateViaCache: 'none' })
  if (loaded()) return
  await new Promise<void>((resolve, reject) => {
    const changed = () => {
      if (!loaded()) return
      cleanup()
      resolve()
    }
    const cleanup = () => {
      clearTimeout(timeout)
      sw.removeEventListener('controllerchange', changed)
    }
    const timeout = setTimeout(() => {
      cleanup()
      reject(Error('启动本地播放超时'))
    }, 4000)
    sw.addEventListener('controllerchange', changed)
    changed()
  })
}

export async function openDAV(data: MediaData, signal: AbortSignal) {
  const { root, username = '' } = data.webdav!
  const url = data.options[0].url
  if (!root || !url.startsWith(root) || new URL(url).origin !== new URL(root).origin || !/^https?:/.test(url)) {
    throw Error('无效的直连地址')
  }
  const login = key(root, username)
  const authorization = logins.get(login)
  if (username && !authorization) throw Error('请输入直连密码')
  await Promise.race([activateWorker(), new Promise<never>((_, reject) =>
    AbortSignal.timeout(5500).addEventListener('abort', () => reject(Error('启动本地播放超时')), { once: true }),
  )])
  signal.throwIfAborted()
  const response = await fetch(url, {
    mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: { Range: 'bytes=0-0', ...(authorization ? { Authorization: authorization } : {}) },
    signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  })
  if (response.status === 401 || response.status === 403) {
    logins.delete(login)
    throw Error('WebDAV 直连认证失败')
  }
  const { size, mime } = data.file
  const contentType = response.headers.get('Content-Type')?.split(';')[0]
  if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes 0-0/' + size) {
    void response.body?.cancel()
    throw Error('直连文件大小不符或未开放 Content-Range')
  }
  void response.body?.cancel()
  const ticket = crypto.randomUUID()
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.source !== navigator.serviceWorker.controller || e.data?.type !== 'vault-dav' || e.data.ticket !== ticket) return
    if (authorization && logins.get(login) !== authorization) return
    e.ports[0]?.postMessage({ url, authorization, size, mime: contentType?.startsWith('video/') ? contentType : mime })
  }, { signal })
  return '/__vault_dav/' + ticket
}
