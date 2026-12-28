// Only handle synthetic media requests from a controlled Vault page. Obtain
// the source per request so worker restarts and seeking need no persisted secret.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

async function sourceFor(clientId, ticket) {
  const client = await self.clients.get(clientId)
  if (!client || new URL(client.url).origin !== self.location.origin) throw Error('No player')
  const channel = new MessageChannel()
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Player inactive')), 3000)
      channel.port1.onmessage = ({ data }) => {
        clearTimeout(timer)
        if (data?.url && /^https?:$/.test(new URL(data.url).protocol)) resolve(data)
        else reject(Error('Player closed'))
      }
      client.postMessage({ type: 'vault-dav', ticket }, [channel.port2])
    })
  } finally {
    channel.port1.close()
  }
}

async function stream(event, ticket) {
  const { url, size, authorization, mime } = await sourceFor(event.clientId, ticket)
  const headers = new Headers()
  if (authorization) headers.set('Authorization', authorization)
  const range = event.request.headers.get('Range')
  if (range) headers.set('Range', range)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 5500)
  let upstream
  try {
    upstream = await fetch(url, {
      method: event.request.method, headers, mode: 'cors', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.any([timeout.signal, event.request.signal]),
    })
  } finally {
    clearTimeout(timer)
  }
  const length = upstream.headers.get('Content-Length')
  const contentRange = upstream.headers.get('Content-Range')
  const valid = range
    ? upstream.status === 206 && validRange(range, size, contentRange, length)
    : upstream.status === 200 && Number(length) === size
  if (!valid || /^(text\/)|xml|json/i.test(upstream.headers.get('Content-Type') || '')) {
    await upstream.body?.cancel()
    throw Error('Unexpected WebDAV response')
  }
  const out = new Headers({
    'Content-Type': /^video\/[\w.+-]+$/i.test(mime) ? mime : 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  })
  if (length) out.set('Content-Length', length)
  if (range) out.set('Content-Range', contentRange)
  return new Response(upstream.body, { status: upstream.status, headers: out })
}

function validRange(range, size, contentRange, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (!match[1] && !match[2])) return false
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0)
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end && contentRange === 'bytes ' + start + '-' + end + '/' + size &&
    (length === null || Number(length) === end - start + 1)
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  const match = /^\/__vault_dav\/([a-f0-9-]{36})$/.exec(url.pathname)
  if (url.origin !== self.location.origin || !match || !['GET', 'HEAD'].includes(event.request.method)) return
  event.respondWith(stream(event, match[1]).catch(() => new Response(null, { status: 502 })))
})
