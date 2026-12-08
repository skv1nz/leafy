#!/usr/bin/env node
/**
 * Phone/tablet helper for Leafy.
 *
 * The desktop build talks to the internet through Electron, which is not bound by the browser
 * CORS rules. A phone only has Chrome, so this little server does two things: it serves the same
 * built bundle over http://127.0.0.1 (a secure context, so the PWA installs) and it opens a
 * server-side path to the same APIs the desktop app uses. range requests are passed through so
 * seeking in a SoundCloud stream still works.
 *
 *   node mobile-server.mjs [webDirectory] [--port 4173] [--host 0.0.0.0]
 *
 * Web directory defaults to Leafy/resources/app/web next to this file; point it at D:/Leafy/dist
 * while developing.
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'

const HERE = resolve(fileURLToPath(import.meta.url), '..')
const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const PORT = Number(readFlag('port', process.env.LEEFY_MOBILE_PORT || 4173))
const HOST = readFlag('host', process.env.LEEFY_MOBILE_HOST || '127.0.0.1')
const positional = args.filter((arg) => !arg.startsWith('--') && !/^\d+$/.test(arg) && !/^\d+\.\d+\.\d+\.\d+$/.test(arg) && arg !== 'localhost')
const WEB = resolve(positional[0] || join(HERE, 'Leafy', 'resources', 'app', 'web'))

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ALLOWED_HOSTS = [
  'api.spotify.com', 'open.spotify.com', 'accounts.spotify.com', 'api-partner.spotify.com',
  'api.music.yandex.net', 'oauth.yandex.ru', 'music.yandex.ru', 'avatars.yandex.net',
  'api-v2.soundcloud.com', 'api.soundcloud.com', 'soundcloud.com', 'm.soundcloud.com', 'w.soundcloud.com',
  'itunes.apple.com', 'api.deezer.com',
  'genius.com', 'api.genius.com', 'api.lyrics.ovh', 'lyrics.ovh', 'lrclib.net',
  'lyrist.vercel.app', 'api.textyl.co',
  'music.youtube.com', 'www.youtube.com', 'youtubei.googleapis.com', 'www.googleapis.com',
  'sndcdn.com', 'soundcloud.cloud', 'scdn.co',
]

function hostAllowed(hostname) {
  const host = hostname.toLowerCase()
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed))
}

function safeTarget(raw) {
  try {
    const url = new URL(raw)
    if (!/^https?:$/.test(url.protocol) || !hostAllowed(url.hostname)) return null
    return url
  } catch {
    return null
  }
}

/* The bridge Electron injects into the page. Without it the bundle behaves like a plain
   website: fetch() hits CORS, SoundCloud has no client id, and the local media proxy is
   unreachable. The shim keeps every call the same shape the renderer already expects. */
const BRIDGE = `<script>
window.leefy = window.leefy || {
  desktop: false,
  platform: 'web',
  mediaProxyBase: '/proxy',
  http: async function (request) {
    const response = await fetch('/net', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
    return await response.json()
  },
  soundcloudClientId: async function (force) {
    const response = await fetch('/sc-client-id' + (force ? '?force=1' : ''))
    return await response.json()
  },
};
</script>`

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
}

async function serveStatic(request, response, pathname) {
  const relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname)
  const filePath = normalize(join(WEB, relative))
  if (!filePath.startsWith(WEB + sep) && filePath !== join(WEB, 'index.html')) {
    response.writeHead(403)
    response.end('forbidden')
    return
  }
  let target = filePath
  try {
    const info = await stat(target)
    if (info.isDirectory()) target = join(target, 'index.html')
  } catch {
    // A client-side route has no file of its own; index.html boots the router.
    if (extname(pathname)) { response.writeHead(404); response.end('not found'); return }
    target = join(WEB, 'index.html')
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) throw new Error('not a file')
    if (target.endsWith('index.html')) {
      // The shell is tiny and must never be cached across a rebuild.
      let html = await readFile(target, 'utf8')
      html = html.includes('</body>') ? html.replace('</body>', `${BRIDGE}</body>`) : html + BRIDGE
      response.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' })
      response.end(html)
      return
    }
    const immutable = target.includes(`${sep}assets${sep}`)
    response.writeHead(200, {
      'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'content-length': info.size,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (request.method === 'HEAD') { response.end(); return }
    createReadStream(target).pipe(response)
  } catch {
    response.writeHead(404)
    response.end('not found')
  }
}

function readBody(request) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 2_000_000) { reject(new Error('body too large')); request.destroy(); return }
      chunks.push(chunk)
    })
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function handleNet(request, response) {
  const raw = await readBody(request)
  let payload
  try { payload = JSON.parse(raw) } catch { response.writeHead(400); response.end('{}\n'); return }
  const target = safeTarget(String(payload?.url || ''))
  if (!target) {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: false, status: 0, body: '', error: 'host is not allowed' }))
    return
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const headers = { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' }
    if (payload?.headers && typeof payload.headers === 'object') {
      for (const [name, value] of Object.entries(payload.headers)) {
        if (typeof value === 'string' && /^[a-z0-9-]+$/i.test(name)) headers[name] = value
      }
    }
    const upstream = await fetch(target, {
      method: String(payload?.method || 'GET').toUpperCase(),
      headers,
      body: typeof payload?.body === 'string' && payload.body ? payload.body : undefined,
      redirect: 'follow',
      signal: controller.signal,
    })
    const body = await upstream.text()
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ ok: upstream.ok, status: upstream.status, body }))
  } catch (error) {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ ok: false, status: 0, body: '', error: String(error?.message || error) }))
  } finally {
    clearTimeout(timer)
  }
}

let clientCache = { id: '', at: 0 }

async function soundcloudClientId(force) {
  const fresh = Date.now() - clientCache.at < 60 * 60 * 1000
  if (!force && clientCache.id && fresh) return clientCache.id
  try {
    const page = await fetch('https://soundcloud.com/', { headers: { 'user-agent': UA } })
    if (!page.ok) return ''
    const html = await page.text()
    const assets = [...new Set([...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)].map((match) => match[0]))]
    for (const asset of assets.slice(0, 16)) {
      const js = await (await fetch(asset, { headers: { 'user-agent': UA } })).text()
      const match = /client_id\s*[:=]\s*["']([A-Za-z0-9]{20,})["']/.exec(js)
      if (!match) continue
      const id = match[1]
      const check = await fetch(`https://api-v2.soundcloud.com/search/tracks?q=ambient&limit=1&client_id=${encodeURIComponent(id)}`)
      if (!check.ok) continue
      clientCache = { id, at: Date.now() }
      return id
    }
  } catch {
    // No id: the app falls back to iTunes and its own catalogue.
  }
  return ''
}

async function handleClientId(request, response, url) {
  const id = await soundcloudClientId(url.searchParams.get('force') === '1')
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(id ? JSON.stringify({ ok: true, clientId: id }) : JSON.stringify({ ok: false, error: 'client id is unavailable' }))
}

async function handleProxy(request, response, url) {
  const target = safeTarget(url.searchParams.get('u') || '')
  if (!target) { response.writeHead(403); response.end('blocked host'); return }
  const headers = { 'user-agent': UA }
  if (request.headers.range) headers.range = request.headers.range
  try {
    const upstream = await fetch(target, { headers, redirect: 'follow' })
    const passthrough = {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
      'cache-control': 'no-store',
    }
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const value = upstream.headers.get(name)
      if (value) passthrough[name] = value
    }
    response.writeHead(upstream.status, passthrough)
    if (!upstream.body || request.method === 'HEAD') { response.end(); return }
    Readable.fromWeb(upstream.body).pipe(response)
  } catch (error) {
    if (!response.headersSent) response.writeHead(502)
    response.end(String(error?.message || error))
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || '/', 'http://localhost')
  try {
    if (url.pathname === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, web: WEB }))
      return
    }
    if (url.pathname === '/net') { await handleNet(request, response); return }
    if (url.pathname === '/sc-client-id') { await handleClientId(request, response, url); return }
    if (url.pathname === '/proxy') { await handleProxy(request, response, url); return }
    await serveStatic(request, response, url.pathname)
  } catch (error) {
    if (!response.headersSent) response.writeHead(500)
    response.end(String(error?.message || error))
  }
})

server.listen(PORT, HOST, () => {
  const lan = Object.values(networkInterfaces()).flat().filter((entry) => entry && entry.family === 'IPv4' && !entry.internal)
  console.log(`Leafy mobile: http://127.0.0.1:${PORT}  (web: ${WEB})`)
  for (const entry of lan) console.log(`  in the same Wi-Fi: http://${entry.address}:${PORT}`)
  console.log('Phone over USB: adb reverse tcp:4173 tcp:4173, then open http://127.0.0.1:4173 on the phone.')
})

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
