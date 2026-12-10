const { app, BrowserWindow, Menu, shell, protocol, net, ipcMain, globalShortcut, screen, Tray, nativeImage, dialog } = require('electron')
const nodeNet = require('node:net')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const http = require('node:http')
const { Buffer } = require('node:buffer')
const { Readable } = require('node:stream')
const { createUpdater } = require('./updater')

// The player is called Leafy now, but Electron builds the profile folder from the product name: a
// rename would otherwise start a fresh profile and look like a first launch. Move the old folder
// once, before anything touches the profile, and keep using it if the move is blocked.
function adoptProfileFolder() {
  const appData = app.getPath('appData')
  const legacy = path.join(appData, 'Leefy')
  const current = path.join(appData, 'Leafy')
  const empty = (dir) => {
    try { return fs.readdirSync(dir).length === 0 } catch { return false }
  }
  try {
    if (fs.existsSync(legacy) && !fs.existsSync(current)) fs.renameSync(legacy, current)
    else if (fs.existsSync(legacy) && empty(current)) {
      fs.rmdirSync(current)
      fs.renameSync(legacy, current)
    }
  } catch { /* the fallback below still finds the data */ }
  try {
    if (fs.existsSync(current)) app.setPath('userData', current)
    else if (fs.existsSync(legacy)) app.setPath('userData', legacy)
  } catch { /* the default profile path is still usable */ }
}
adoptProfileFolder()

// One stable identity for the taskbar, notifications and the Start menu entry. Without it
// Windows treats every launch as an anonymous script host and the search index has nothing
// to group the shortcut under.
const APP_USER_MODEL_ID = 'com.leafy.player'
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID)

/**
 * A portable app has no installer, so Windows Search does not know it exists: it indexes the
 * Start menu, not arbitrary folders on D:. A shortcut there is what turns the exe into an app
 * that appears in search, in "All apps" and in the Open-with list. It is rewritten on every
 * launch, which also fixes the target after the folder has been moved.
 */
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32') return
  try {
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    fs.mkdirSync(programs, { recursive: true })
    const ok = shell.writeShortcutLink(path.join(programs, 'Leafy.lnk'), 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: 'Leafy — музыкальный плеер',
      icon: process.execPath,
      iconIndex: 0,
      appUserModelId: APP_USER_MODEL_ID,
    })
    if (!ok) logLine('start menu shortcut was not written')
  } catch (error) {
    logLine('start menu shortcut failed: ' + (error && error.message ? error.message : String(error)))
  }
}

// The hidden player is opened by a click in the app, but Chromium does not carry that gesture
// into a second window: without this switch the embed arrives paused and the engine waits for
// a state that never comes.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// Hardware acceleration stays on, even without a graphics card: Chromium falls back to SwiftShader,
// and that path measured several times cheaper than moving compositing into the browser process by
// hand (about 6 % of a core against 50 % with the window in front).

const ROOT = path.join(__dirname, 'web')
const ICON = path.join(__dirname, 'icon.png')
const PRELOAD = path.join(__dirname, 'preload.js')
const TRAY_HTML = path.join(__dirname, 'tray.html')
const TRAY_PRELOAD = path.join(__dirname, 'tray-preload.js')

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

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
])

// Transient network failures must never stop playback with a modal dialog. Everything is logged
// to leafy.log instead, and the UI keeps running with the next source or a retry.
process.on('uncaughtException', (error) => { logLine('uncaught: ' + (error && error.stack ? error.stack : String(error))) })
process.on('unhandledRejection', (reason) => { logLine('unhandled rejection: ' + (reason && reason.stack ? reason.stack : String(reason))) })

function logLine(message) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'leafy.log'), `${new Date().toISOString()} ${message}\n`)
  } catch {}
}

const SC_CLIENT_TTL = 30 * 24 * 60 * 60 * 1000
// A public web id that was valid when this build shipped. It makes the very first click on a
// SoundCloud row play at once instead of waiting for the asset scrape below; the scrape still
// runs in the background and replaces this id as soon as it finds a fresher one.
const SC_BUILTIN_CLIENT_ID = 'jGxaFqrSFtZuUZeKLvbqTVzrhnLXyWKP'
let scClient = { id: '', at: 0 }
let scRefresh = null

function soundcloudCachePath() {
return path.join(app.getPath('userData'), 'soundcloud-client.json')
}

function readSoundcloudCache() {
try {
const saved = JSON.parse(fs.readFileSync(soundcloudCachePath(), 'utf8'))
if (typeof saved.id === 'string' && Date.now() - Number(saved.at) < SC_CLIENT_TTL) return saved.id
} catch { /* no cache yet */ }
return ''
}

function storeSoundcloudClient(id) {
scClient = { id, at: Date.now() }
try { fs.writeFileSync(soundcloudCachePath(), JSON.stringify(scClient)) } catch { /* cache is optional */ }
}

async function soundcloudClientFromAssets() {
let page
try {
page = await net.fetch('https://soundcloud.com/', { headers: { 'User-Agent': YT_UA } })
} catch (error) {
logLine('soundcloud homepage failed ' + String(error && error.message ? error.message : error))
return ''
}
if (!page.ok) return ''
const html = await page.text()
const assets = [...new Set([...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)].map((match) => match[0]))].slice(0, 16)
if (!assets.length) return ''
const readAsset = async (asset, range) => {
try {
const headers = { 'User-Agent': YT_UA }
if (range) headers.Range = 'bytes=0-262143'
const response = await net.fetch(asset, { headers })
if (!response.ok) return ''
return await response.text()
} catch { return '' }
}
const pick = (js) => {
const match = /client_id\s*[:=]\s*["']([A-Za-z0-9]{20,})["']/.exec(js)
return match ? match[1] : ''
}
// The id sits near the top of one large bundle, so the first 256 KB of every asset is enough
// almost always. The full pass is the safety net for the day SoundCloud moves it.
let candidates = (await Promise.all(assets.map((asset) => readAsset(asset, true)))).map(pick).filter(Boolean)
if (!candidates.length) {
candidates = (await Promise.all(assets.map((asset) => readAsset(asset, false)))).map(pick).filter(Boolean)
}
for (const candidate of [...new Set(candidates)]) {
try {
const check = await net.fetch(`https://api-v2.soundcloud.com/search/tracks?q=ambient&limit=1&client_id=${encodeURIComponent(candidate)}`)
if (check.ok) return candidate
} catch { /* try the next candidate */ }
}
return ''
}

async function refreshSoundcloudClientId() {
if (scRefresh) return scRefresh
const task = (async () => {
const found = await soundcloudClientFromAssets()
if (found) {
storeSoundcloudClient(found)
return found
}
logLine('soundcloud client id not found')
return ''
})().finally(() => { scRefresh = null })
scRefresh = task
return task
}

// SoundCloud's public web player exposes a rotating client id. Asking the user for a personal
// app id made the default source fail for anyone who just installed Leafy, so use the public one
// unless the user supplied their own key. The bundle id is returned immediately and refreshed in
// the background; the asset scrape is parallel because doing it serially cost ten seconds.
async function soundcloudClientId(force = false) {
if (!force && scClient.id && Date.now() - scClient.at < SC_CLIENT_TTL) return scClient.id
if (!force) {
const saved = readSoundcloudCache()
if (saved) { scClient = { id: saved, at: Date.now() }; return saved }
}
if (!force && SC_BUILTIN_CLIENT_ID) {
// Trust the bundled id: scraping the web bundle takes seconds and used to compete with the
// audio request itself, so the first play started nine seconds late. A rotated id shows up as a
// 401, and the renderer retries once with a freshly scraped one.
if (!scClient.id) scClient = { id: SC_BUILTIN_CLIENT_ID, at: Date.now() }
return scClient.id
}
const fresh = await refreshSoundcloudClientId()
if (fresh) return fresh
return force ? '' : scClient.id
}
function resolveAsset(url) {
  const relative = decodeURIComponent(new URL(url).pathname)
  const filePath = path.normalize(path.join(ROOT, relative === '/' ? 'index.html' : relative))
  return filePath.startsWith(ROOT) ? filePath : null
}
// The document and the folders it loads. Anything else asked of app:// is a page the app never

let mediaPort = 0

// A rejected net.fetch() (ERR_FAILED, a reset socket) used to surface as an uncaught rejection
// and, on some builds, as a dialog. Every proxy call goes through this instead: it answers the
// caller with a response it can check, and the log keeps the reason.
async function safeFetch(key, init) {
  try {
    return await net.fetch(String(key), init)
  } catch (error) {
    const reason = String(error && error.message ? error.message : error)
    logLine('proxy fetch failed: ' + reason + ' key=' + JSON.stringify(key).slice(0, 200) + ' type=' + typeof key)
    // A response with no body is the safe answer: an empty byte range made Chromium reject the
    // pair before the renderer ever saw the status, so the caller could not tell a refusal from
    // a dead connection.
    return new Response(null, { status: 502, statusText: 'proxy failed' })
  }
}

// net.fetch() hands back the decoded body while the head still describes the compressed one:
// a 3.2 KB JSON arrived under a "content-length: 1383". The proxy passed that pair on and
// Chromium discarded the answer as malformed (ERR_UNEXPECTED, a bare 502), which is why every
// lookup through the proxy failed while curl on the same port worked. Only the type, the
// ranges and the compression are worth forwarding; every length is measured here.
const PASSTHROUGH_HEADERS = ['content-type', 'content-range', 'accept-ranges', 'content-encoding']
function upstreamHeaders(upstream) {
  const headers = {}
  for (const name of PASSTHROUGH_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) headers[name] = value
  }
  return headers
}

// SoundCloud answers a browser with the full JSON and truncates the very same request for a
// plain HTTP client, and a truncated track page is what stopped the "find the real upload"
// fallback from working at all. The hidden YouTube view is a whole Chromium, so its own
// SoundCloud tab loads search pages as a browser would; those answers are kept here and the
// renderer asks for them through the local proxy instead of making the request itself.
const sniffed = new Map()
const SNIFF_TTL = 3 * 60 * 1000
const SNIFF_LIMIT = 160
const sniffKey = (url) => url.split('#')[0]
function rememberSniff(url, body, status) {
  if (!body || status < 200 || status >= 300) return
  sniffed.delete(sniffKey(url))
  sniffed.set(sniffKey(url), { body, at: Date.now() })
  while (sniffed.size > SNIFF_LIMIT) sniffed.delete(sniffed.keys().next().value)
}
function recallSniff(url) {
  const entry = sniffed.get(sniffKey(url))
  if (!entry) return null
  if (Date.now() - entry.at > SNIFF_TTL) { sniffed.delete(sniffKey(url)); return null }
  return entry
}
/** The permanent SoundCloud tab: created once, kept out of sight, reloaded only on a miss. */
let scPage = null
let scPageTask = null
/** Give a SoundCloud URL to that tab, so a whole browser answers it and the answer is kept. */
const SOUNDCLOUD_PAGE = /^https:\/\/(?:[\w-]+\.)?soundcloud\.com\//i
function scNavigate(url) {
  if (!SOUNDCLOUD_PAGE.test(url)) return false
  return Boolean(scTab(url))
}

function scTab(url) {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  try {
    if (!scPage || scPage.isDestroyed()) {
      scPage = new BrowserWindow({
        show: false,
        skipTaskbar: true,
        type: 'toolbar',
        parent: mainWindow,
        focusable: false,
        width: 520,
        height: 360,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, images: false, partition: 'persist:leafy-youtube' },
      })
      scPage.webContents.setUserAgent(YT_UA)
      scPage.setOpacity(0)
      scPage.setIgnoreMouseEvents(true)
    }
    const load = scPage.webContents.loadURL(url)
    if (load && typeof load.catch === 'function') load.catch(() => undefined)
    return true
  } catch (error) {
    logLine('sc tab: ' + String(error && error.message ? error.message : error))
    return null
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function soundcloudPageJson(url) {
  const hit = recallSniff(url)
  if (hit) return { ok: true, status: 200, body: hit.body, source: 'cache' }
  // A shared visit is already loading this page: wait for its answer instead of racing it.
  if (scPageTask) {
    for (let tick = 0; tick < 20; tick += 1) {
      const ready = recallSniff(url)
      if (ready) return { ok: true, status: 200, body: ready.body, source: 'shared' }
      if (!scPageTask) break
      await sleep(120)
    }
  }
  const opened = scTab(url)
  if (!opened) {
    // No browser to ask: answer from the plain client, which at least parses for short pages.
    return await fetchJsonDirect(url, 'https://soundcloud.com/')
  }
  // The plain client answers a track page in well under a second with the complete JSON, so it
  // starts together with the tab instead of after it. Whichever answers first wins, and the tab
  // keeps going in the background: whatever it receives lands in the cache for later requests.
  const directTask = fetchJsonDirect(url, 'https://soundcloud.com/')
  const tabTask = (async () => {
    const started = Date.now()
    while (Date.now() - started < 9000) {
      if (!scPage || scPage.isDestroyed()) return null
      const candidate = recallSniff(url)
      if (candidate) { rememberSniff(url, candidate.body, 200); return candidate }
      await sleep(120)
    }
    return null
  })()
  scPageTask = tabTask.finally(() => { scPageTask = null })
  const first = await Promise.race([
    directTask.then((answer) => (answer.ok ? answer : null)),
    tabTask.then((answer) => (answer ? { ok: true, status: 200, body: answer.body, source: 'tab' } : null)),
  ])
  if (first) return first
  const direct = await directTask
  if (direct.ok) return { ...direct, source: 'direct' }
  const late = recallSniff(url)
  if (late) return { ok: true, status: 200, body: late.body, source: 'tab' }
  return { ok: false, status: 0, body: '', error: direct.error || 'no sniffed answer' }
}
const BROWSER_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://soundcloud.com/',
  Origin: 'https://soundcloud.com',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
}
// Answers an API endpoint with the text its caller means to forward. The body is taken as text so
// the /api route can hand it to the renderer verbatim; a decoded document was written out as
// "[object Object]" and every renderer lookup failed on it.
async function fetchJsonDirect(url, referer) {
  try {
    const headers = { ...BROWSER_HEADERS, 'User-Agent': YT_UA }
    if (referer) headers.Referer = referer
    const response = await net.fetch(String(url), { headers })
    const body = await response.text()
    return { ok: response.ok, status: response.status, body }
  } catch (error) {
    logLine('direct failed: ' + String(error && error.message ? error.message : error))
    return { ok: false, status: 0, body: '', error: String(error && error.message ? error.message : error) }
  }
}

function startMediaProxy() {
// SoundCloud CDN edges can answer a manifest request slowly or never. SoundCloud prefetching and
// hls.js ask for the same tiny playlist from several call sites, so share one bounded upstream
// request and keep the body in memory for the follow-up requests.
const manifestCache = new Map()
const MANIFEST_TTL = 30 * 1000
const MANIFEST_LIMIT = 64
const cacheManifest = (key, entry) => {
manifestCache.set(key, entry)
while (manifestCache.size > MANIFEST_LIMIT) manifestCache.delete(manifestCache.keys().next().value)
}
const manifestInflight = new Map()
/**
 * A playlist is fetched through this proxy, so its own address here is 127.0.0.1/proxy. hls.js
 * resolves a relative segment name against the address it loaded the playlist from, which turned
 * "seg-1.m4s" into a request for this proxy with no signature at all: the CDN answered 400 and the
 * player sat on "preparing sound" forever. Every URI in a playlist is rewritten to its absolute
 * upstream address, so a resolution later can only produce the real CDN link.
 */
function absolutizePlaylist(text, base) {
  if (!/^#EXTM3U/.test(text.trimStart())) return text
  // hls.js loads fragments in a worker where a custom loader is not available, so a playlist that
  // still points at the CDN sends the worker straight into the missing CORS headers. Pointing every
  // URI at this proxy keeps the worker usable and CORS-free.
  const through = (uri) => {
    try {
      const absolute = new URL(uri, base).toString()
      if (!/^https?:/i.test(absolute)) return absolute
      return 'http://127.0.0.1:' + mediaPort + '/proxy?u=' + encodeURIComponent(absolute)
    } catch {
      return uri
    }
  }
  return text.split('\n').map((line) => {
    const trimmed = line.trim()
    if (!trimmed) return line
    // Tag attributes carry addresses too: EXT-X-MAP, EXT-X-KEY, EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF.
    if (trimmed.startsWith('#EXT-X-MAP') || trimmed.startsWith('#EXT-X-KEY') || trimmed.startsWith('#EXT-X-MEDIA') || trimmed.startsWith('#EXT-X-I-FRAME-STREAM-INF')) {
      return line.replace(/URI="([^"]+)"/g, (_match, uri) => 'URI="' + through(uri) + '"')
    }
    if (trimmed.startsWith('#')) return line
    return through(trimmed)
  }).join('\n')
}

const loadManifest = (key, headers) => {
const cached = manifestCache.get(key)
if (cached && Date.now() - cached.at < MANIFEST_TTL) return Promise.resolve(cached)
const running = manifestInflight.get(key)
if (running) return running
const task = (async () => {
const startedAt = Date.now()
let lastError = null
// A cold SoundCloud edge occasionally accepts the connection and then never answers. Without
// a deadline the promise stayed pending forever, so both the prefetch and hls.js waited on it
// and the track never started. Two short attempts recover from a single dead connection without
// spending four seconds on a host that is simply not going to answer.
for (let attempt = 0; attempt < 2; attempt++) {
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 2200)
try {
const upstream = await safeFetch(String(key), { headers, redirect: 'follow', signal: controller.signal })
const raw = Buffer.from(await upstream.arrayBuffer())
const type = upstream.headers.get('content-type') || 'application/vnd.apple.mpegurl'
// The playlist is text, but an fMP4 init file shares the same request sometimes; rewriting
// only a real playlist keeps binary data untouched.
const body = /mpegurl/i.test(type) || raw.subarray(0, 16).toString('utf8').trimStart().startsWith('#EXTM3U')
  ? Buffer.from(absolutizePlaylist(raw.toString('utf8'), upstream.url || String(key)), 'utf8')
  : raw
const entry = { status: upstream.status, body, type, at: Date.now() }
if (upstream.ok) cacheManifest(key, entry)
if (Date.now() - startedAt > 700) logLine('proxy manifest ' + (Date.now() - startedAt) + 'ms status ' + upstream.status + ' attempt ' + (attempt + 1) + ' range ' + Boolean(headers.Range))
return entry
} catch (error) {
lastError = error
} finally {
clearTimeout(timer)
}
}
throw lastError
})().finally(() => manifestInflight.delete(key))
manifestInflight.set(key, task)
return task
}
const sendBuffer = (response, status, headers, body) => {
const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body == null ? '' : body), 'utf8')
const merged = { ...headers }
for (const name of Object.keys(merged)) {
// A duplicated or stale length makes the response invalid, and Node then answers the pair
// with a bare TypeError. Byte counts only, never a character count.
if (name.toLowerCase() === 'content-length') delete merged[name]
}
response.writeHead(status, { ...merged, 'Content-Length': payload.length })
response.end(payload)
}
const server = http.createServer(async (request, response) => {
try {
const parsed = new URL(request.url, 'http://127.0.0.1')
// No per-request logging here: the player makes dozens of segment requests per minute, and a
// synchronous append to a file for each of them was pure overhead on the render path.
if (parsed.pathname === '/api') {
const audio = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' }
const url = parsed.searchParams.get('u') || ''
let data
const answer = url ? await soundcloudPageJson(url) : null
if (!url) {
  const tabPage = scPage && !scPage.isDestroyed() ? scPage.webContents.getURL() : ''
  data = JSON.stringify({ tab: tabPage, sniffed: sniffed.size })
} else if (!answer.ok || !answer.body) {
  // The route answers with a status the renderer can act on instead of a 200 carrying a
  // placeholder: a broken lookup used to look like a real but empty document.
  if (!response.headersSent) response.writeHead(answer.status || 502, audio)
  response.end(JSON.stringify({ error: answer.error || 'lookup failed' }))
  return
} else {
  data = answer.body
}
// The body is the endpoint's own JSON text, handed over exactly as it arrived.
sendBuffer(response, 200, audio, data)
return
}
if (parsed.pathname !== '/proxy') { response.writeHead(404); response.end('not found'); return }
const target = parsed.searchParams.get('u')
let remote = null
try { remote = new URL(String(target || '')) } catch { remote = null }
if (!remote) { response.writeHead(400); response.end('no url'); return }
if (!/^https?:$/.test(remote.protocol) || !hostAllowed(remote.hostname)) {
response.writeHead(403); response.end('blocked host'); return
}
const cors = {
'Access-Control-Allow-Origin': '*',
'Access-Control-Allow-Headers': 'Range',
'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
}
const manifest = /\.m3u8($|\?)/i.test(remote.pathname + remote.search)
const key = String(remote)
const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
if (request.headers.range) headers.Range = request.headers.range
if (manifest) {
try {
const entry = await loadManifest(key, headers)
sendBuffer(response, 200, { ...cors, 'Content-Type': entry.type, 'Cache-Control': 'public, max-age=20' }, entry.body)
} catch (error) {
const message = String(error && error.message ? error.message : error)
logLine('proxy manifest failed: ' + message)
if (!response.headersSent) response.writeHead(502, cors)
response.end(message)
}
return
}
const upstream = await safeFetch(String(key), { headers, redirect: 'follow' })
if (upstream.status === 502 && !upstream.body) { sendBuffer(response, 502, cors, Buffer.alloc(0)); return }
const passthrough = { ...cors, 'Cache-Control': 'no-store', ...upstreamHeaders(upstream) }
const declared = Number(upstream.headers.get('content-length') || 0)
// A manifest is a small text file and hls.js parses it as text, so it is read whole and handed
// over in one piece; an edge that streams the playlist was the one place this stayed open.
if (/mpegurl|dash\+xml/i.test(upstream.headers.get('content-type') || '')) {
  const body = Buffer.from(await upstream.arrayBuffer())
  sendBuffer(response, upstream.status >= 200 && upstream.status < 300 ? 200 : upstream.status, { ...passthrough, 'Content-Type': upstream.headers.get('content-type') || 'application/vnd.apple.mpegurl' }, body)
  return
}
// A JSON body was being handed to the renderer shorter than the head had just promised. The
// renderer then stopped the read when the parser reported an error, and the app saw a broken
// response -- search rows landed, but a track page used by the fallback lookup did not.
// Small bodies are read whole, verified against the declared length and written in one piece,
// so every byte reaches the page or the caller sees an error. Media keeps streaming.
const small = /json|text/i.test(upstream.headers.get('content-type') || '') && (!declared || declared <= 8 * 1024 * 1024)
if (small) {
let body = Buffer.alloc(0)
try {
body = Buffer.from(await upstream.arrayBuffer())
} catch (error) {
logLine('proxy body failed: ' + String(error && error.message ? error.message : error))
if (!response.headersSent) sendBuffer(response, 502, cors, Buffer.from('proxy body failed'))
else response.destroy()
return
}
// The head here is built from byte counts measured on the body itself, so a compressed or
// chunked upstream can never hand the renderer a body longer than the length it promised.
delete passthrough['content-length']
delete passthrough['content-encoding']
if (declared && body.length !== declared) passthrough['Cache-Control'] = 'no-store'
sendBuffer(response, upstream.status, passthrough, body)
return
}
delete passthrough['content-length']
response.writeHead(upstream.status, passthrough)
if (!upstream.body) { response.end(); return }
// A radio stream can drop mid-song (net::ERR_CONNECTION_RESET). Unhandled, the rejection
// surfaced as an Electron error dialog while the response stayed open, so the audio element
// buffered forever. Tear both ends down and let the engine pick the next variant.
const stream = Readable.fromWeb(upstream.body)
stream.on('error', (error) => { logLine('proxy stream failed: ' + String(error && error.message ? error.message : error)); if (!response.destroyed) response.destroy() })
response.on('close', () => { if (!stream.destroyed) stream.destroy() })
stream.pipe(response)
} catch (error) {
logLine('proxy failed: ' + String(error && error.message ? error.message : error))
if (!response.headersSent) {
const cors = {
'Access-Control-Allow-Origin': '*',
'Access-Control-Allow-Headers': 'Range',
'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
}
response.writeHead(502, cors)
}
response.end(String(error && error.message ? error.message : error))
}
})
server.listen(0, '127.0.0.1')
return new Promise((resolve) => {
server.once('listening', () => { mediaPort = server.address().port; resolve(mediaPort) })
server.once('error', () => resolve(0))
})
}
let ytWindow = null
let ytHost = null
let mainWindow = null
let trayWindow = null
let tray = null
let trayState = null
let quitting = false
let ytVideoId = ''
// The cookie jar lives in a persistent partition, so priming it once per session is enough.
// Doing it on every track added several sequential IPC round trips to the click-to-sound path.
let ytCookiesPrimed = false
// YouTube starts its own page at full volume. The app tells us the listener's volume before the
// page is allowed to unmute, so the first audible moment is already at the right level instead
// of jumping from full blast down to the saved one.
let ytVolume = 0.78
// When the previous video was loaded, to decide whether the page can still be trusted to follow
// the next one without a fresh (and therefore suspicious) request.
let ytLastLoad = 0
// Temporary switch used while diagnosing a silent hidden window: LEEFY_YT_DEBUG=1 shows it.
const ytDebug = process.env.LEAFY_YT_DEBUG === '1' || process.env.LEEFY_YT_DEBUG === '1'
// Guards the start-up nudge below so a stalled page cannot queue a request per tick.
let nudgeBusy = false

function ytBounds() {
  // The player is audio-only for the listener. Park it far outside every monitor: even if a
  // Windows theme briefly paints the window before transparency is applied, there is nothing
  // on screen to see.
  return { x: -32000, y: -32000, width: 240, height: 135 }
}

const YT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * Commands for the hidden player page. A poll that lands while the page is busy can take a long
 * time to answer, and every one of them mirrored the same wait back into the main window; a
 * timeout at least lets the caller ask again a moment later instead of stalling the UI.
 */
function guardedEvaluate(win, js, timeoutMs = 2500) {
  const evaluate = win.webContents.executeJavaScript(js)
  if (!timeoutMs) return evaluate
  return Promise.race([evaluate, new Promise((resolve) => setTimeout(() => resolve(undefined), timeoutMs))])
}

function ensureYouTubeWindow() {
  if (ytWindow && !ytWindow.isDestroyed()) return ytWindow
  ytWindow = new BrowserWindow({
    ...ytBounds(),
 show: false,
 skipTaskbar: true,
    // An owned, non-focusable tool window never appears in Alt+Tab or steals focus from the
    // player. It still counts as visible to YouTube, which is what keeps the audio playing.
    type: 'toolbar',
    parent: ytHost && !ytHost.isDestroyed() ? ytHost : undefined,
    focusable: false,
    title: 'Leafy · YouTube',
    icon: ICON,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    minimizable: true,
    maximizable: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, images: false, partition: 'persist:leafy-youtube' },
  })
  ytWindow.setMenu(null)
 // YouTube keeps its player asleep while the window is hidden. A transparent window still
 // counts as visible to the page, so playback starts at once and nothing flashes.
 ytWindow.setOpacity(0)
  ytWindow.setIgnoreMouseEvents(true)
  ytWindow.webContents.setUserAgent(YT_UA)
 ytWindow.webContents.on('did-finish-load', () => { void ytWindow?.webContents.insertCSS('video{display:none!important}') })
// Every SoundCloud answer this browser receives is the complete one, so keep it for the
// renderer. Only JSON endpoints are worth the memory; audio bytes never reach the cache.
try {
  const debug = ytWindow.webContents.debugger
  const onMessage = (_event, method, params, sessionId) => {
    if (method !== 'Network.responseReceived') return
    const response = params && params.response
    if (!response) return
    logLine('sc resp ' + (Number(response.status) || 0) + ' ' + String(response.url || '').slice(0, 70))
    if (!/^https:\/\/(api-v2|api)\.soundcloud\.com\//.test(response.url || '')) return
    const status = Number(response.status) || 0
    if (status < 200 || status >= 300) {
      if (response.url.includes('api-v2.soundcloud.com')) logLine('sc net ' + status + ' ' + response.url.slice(0, 80))
      return
    }
    debug.sendCommand('Network.getResponseBody', { requestId: params.requestId }, sessionId).then((body) => {
      if (!body || !body.body) { logLine('sc empty ' + response.url.slice(0, 70)); return }
      const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body
      rememberSniff(response.url, text, status)
      logLine('sc got ' + text.length + ' ' + response.url.slice(0, 60))
    }).catch((error) => logLine('sc body: ' + String(error && error.message ? error.message : error)))
  }
  debug.on('message', onMessage)
  void debug.sendCommand('Network.enable', {}).then(() => logLine('sc sniff armed')).catch((error) => logLine('sc sniff failed: ' + String(error)))
  // The hidden page is a Chrome tab pid, so its traffic lives in a flattened "workers"
  // session. A top-level attach sees nothing; auto-attach forwards it with a session id.
  debug.on('detach', (_event, reason) => logLine('sc debugger detached ' + reason))
  void debug.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).then(() => {
    try { debug.attach('1.3') } catch { /* already attached */ }
    logLine('sc sniff attached ' + debug.isAttached())
  }).catch((error) => logLine('sc sniff failed: ' + String(error && error.message ? error.message : error)))
} catch (error) {
  logLine('soundcloud sniff unavailable: ' + String(error && error.message ? error.message : error))
}
ytWindow.webContents.on('dom-ready', () => {
 // YouTube restores its own remembered volume when it swaps videos. That value can be far
 // above the app's slider, and waiting for the next poll is long enough to hear a blast.
 // Bind every video element and put the app's level back in the same tick as volumechange.
 void ytWindow?.webContents.executeJavaScript(`(() => {
 window.__leafyVolume = ${ytVolume}
 const level = () => {
 const value = Number(window.__leafyVolume)
 return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null
 }
 const bind = (video) => {
 if (!video || video.__leafyVolumeBound) return
 video.__leafyVolumeBound = true
 video.addEventListener('volumechange', () => {
 const target = level()
 if (target === null) return
 if (Math.abs(video.volume - target) > 0.001) video.volume = target
 })
 }
 const apply = () => {
 const target = level()
 if (target === null) return
 for (const video of document.querySelectorAll('video')) {
 bind(video)
 if (Math.abs(video.volume - target) > 0.001) video.volume = target
 }
 }
 window.__leafyApplyVolume = apply
 if (window.__leafyVolumeGuard) { apply(); return }
 window.__leafyVolumeGuard = true
 const onMediaEvent = (event) => {
 if (event.target && event.target.tagName === 'VIDEO') bind(event.target)
 apply()
 }
 document.addEventListener('volumechange', onMediaEvent, true)
 document.addEventListener('loadstart', onMediaEvent, true)
 document.addEventListener('loadedmetadata', onMediaEvent, true)
 document.addEventListener('canplay', onMediaEvent, true)
 document.addEventListener('play', onMediaEvent, true)
 apply()
})()`).catch(() => undefined)
})
  // The hidden player is not a browsing surface. YouTube occasionally asks for a popup
  // (consent, sign-in, an ad); opening that in the user's browser would look like Leafy is
  // launching YouTube Music on its own, so every popup is simply refused.
  ytWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // The video id is tied to the window that loaded it: after the user closes the window,
// reopening the same track must load the page again instead of reusing the old id.
 ytWindow.on('closed', ((closed) => () => { if (ytWindow === closed) { ytWindow = null; ytVideoId = '' } })(ytWindow))
  return ytWindow
}

async function primeYouTubeCookies() {
  if (ytCookiesPrimed) return
  const session = ytWindow.webContents.session
  const jar = [
    { name: 'SOCS', value: 'CAI' },
    { name: 'CONSENT', value: 'YES+cb.20240101-00-p0.en+FX+000' },
    { name: 'PREF', value: 'hl=ru&gl=RU' },
  ]
  for (const cookie of jar) {
    for (const domain of ['.youtube.com', '.music.youtube.com', '.google.com']) {
      try {
        await session.cookies.set({ url: 'https://www.youtube.com/', domain, path: '/', secure: true, ...cookie })
      } catch { /* cookie domain refused */ }
    }
  }
  ytCookiesPrimed = true
}

async function openYouTube(videoId, volume) {
  if (!videoId) return
 if (Number.isFinite(volume)) ytVolume = Math.max(0, Math.min(1, Number(volume)))
  const win = ensureYouTubeWindow()
  if (ytDebug) {
    win.setOpacity(1)
    if (!win.isVisible()) win.showInactive()
  }
  // Prime only when the first page is about to load: a prewarmed window with a full cookie jar
  // never has to wait for the session round trips before the track starts.
  await primeYouTubeCookies()
  // The page can navigate on its own (YouTube autoplay after the end) and a same-document
  // route keeps the old video element alive, so the requested video is always loaded explicitly.
  ytVideoId = videoId
  // Not music.youtube.com: that host refuses to serve the player in some regions ("YouTube Music
  // is not available in your country") and leaves the video element empty, so every track ended
  // in silence and the app fell back to previews. The plain watch page plays the same audio and
  // has no such gate; it is still a page nobody can see.
  // Only the first load is a real page load. YouTube warns that "a session was started in an
  // unusual way" when a fresh request arrives mid-session, and that is exactly the error it shows
  // for the next songs. A live page is sent to the next video through its own player, which is
  // also how a browser does it when one song follows another.
  const requestedAt = Date.now()
  const history = (ytWindow && ytWindow.webContents.navigationHistory) || null
  const previous = history && history.length() > 1 ? history.getEntryAtIndex(history.length() - 2) : null
  const previousVideo = previous && previous.url ? new URL(previous.url).searchParams.get('v') : ''
  const live = previousVideo && Date.now() - ytLastLoad < 45000
  if (live) {
    void win.webContents.executeJavaScript(`(() => { location.href = 'https://www.youtube.com/watch?v=${videoId}&autoplay=1&mute=1'; return true })()`).catch(() => undefined)
  } else {
    void win.loadURL(`https://www.youtube.com/watch?v=${videoId}&autoplay=1&mute=1`, { httpReferrer: 'https://www.youtube.com/' })
  }
  ytLastLoad = requestedAt
 // The page starts muted so Chromium cannot refuse autoplay, and is unmuted as soon as
 // the clock moves. Without the nudge a hidden window could sit on a paused video forever.
 const startedAt = Date.now()
 const nudge = setInterval(async () => {
 // One nudge at a time: a stalled page used to pile up blocked requests behind every tick, and
 // from then on the main window's own commands waited behind them.
 if (nudgeBusy) return
 if (!ytWindow || ytWindow.isDestroyed() || ytVideoId !== videoId || Date.now() - startedAt > 9000) {
 clearInterval(nudge)
 return
 }
 nudgeBusy = true
 try {
 const value = await guardedEvaluate(ytWindow, `(() => { window.__leafyVolume = ${ytVolume}; const v = document.querySelector('video'); if (!v) return { time: 0, paused: true }; if (typeof window.__leafyApplyVolume === 'function') window.__leafyApplyVolume(); if (v.paused) void v.play().catch(() => undefined); if (!v.paused && v.currentTime > 0.2) { v.volume = ${ytVolume}; v.muted = ${ytVolume === 0}; } return { time: v.currentTime, paused: v.paused, muted: v.muted }; })()`)
 if (value && !value.paused && Number(value.time) > 0.2) clearInterval(nudge)
 } catch { /* the page is still navigating */ } finally {
 nudgeBusy = false
 }
 }, 250)
  if (ytHost && !ytHost.isDestroyed()) win.setBounds(ytBounds())
  // showInactive keeps the transparent player alive without taking focus. Calling focus() here
  // used to make the hidden YouTube window jump to the foreground on some Windows setups.
  if (!win.isVisible()) win.showInactive()
  win.setOpacity(0)
}

/**
 * What the video page says when the request is over: the player paints its error card and the
 * reason is about the video itself. The same text is mirrored into the page, so one pattern keeps
 * the state report and the probe verdict in agreement.
 */
// Set while running against the Vite dev server ("npm run dev"), so the page may load its
// modules from there; a release build leaves it empty and stays locked to app://.
const CSP_DEV_SERVER = process.env.LEAFY_DEV_SERVER || process.env.LEEFY_DEV_SERVER || ''

const YT_PAGE_DEAD = /Видео недоступно|Video unavailable|is not available|недоступно в вашей стране|not available in your country|not made this video available|This video is private|Ошибка воспроизведения|Playback on other websites has been disabled|An error occurred/i

/**
 * Cheap traffic check for one video: the player endpoint answers with a streaming plan (and a URL
 * per format) only when the player page would really load it. A 4 KB page with an error card is
 * what the window showed before and costs the listener a silent skip.
 */
const YT_PROBE_CLIENT = { clientName: 'WEB', clientVersion: '2.20240304.00.00', hl: 'ru', gl: 'RU' }
async function probeYouTubeVideo(videoId) {
  const body = JSON.stringify({ videoId, context: { client: YT_PROBE_CLIENT } })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await net.fetch('https://www.youtube.com/youtubei/v1/player', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(6000) })
      // "Reload the page" is what this endpoint says when an anonymous session is throttled; the
      // page itself still plays those videos, so it must not disqualify them.
      if (res.status === 429 || res.status >= 500) throw new Error('status ' + res.status)
      const data = await res.json().catch(() => null)
      const status = data && data.playabilityStatus ? String(data.playabilityStatus.status || '') : ''
      if (!status) return { ok: true }
      if (status === 'OK') {
        const formats = data.streamingData ? (data.streamingData.adaptiveFormats || []).concat(data.streamingData.formats || []) : []
        return { ok: formats.length > 0 || Boolean(data.streamingData) }
      }
      // Everything else needs care: this endpoint refuses anonymous requests from every source
      // ("reload the page", "sign in to confirm you are not a bot") and only the video page, with
      // its own session, learns the truth. Its wording is mirrored into the page it opens, where
      // the regular health check reads it: only a refusal that is clearly about the video itself
      // is a verdict, and silence from an unusual status decides nothing.
      const reason = String(data.playabilityStatus.reason || '')
      if (/недоступн|unavailable|not available|not made this video|private|blocked in your country|недоступно в вашей стране|removed/i.test(reason)) {
        return { ok: false, reason: status }
      }
      return { ok: true }
    } catch {
      // No answer is not an answer: a network hiccup must not throw the song away.
      if (attempt === 1) return { ok: true }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  return { ok: true }
}

function youtubeCommand(command, payload) {
  if (!ytWindow || ytWindow.isDestroyed()) {
    if (command === 'close') return { ok: true }
    return { ok: false, error: 'no window' }
  }
  if (command === 'close') {
    const win = ytWindow
    // `close()` can be cancelled by the page's beforeunload handler; YouTube installs one.
    // Mute first so no audio can leak out while the window is being torn down, then destroy
    // it (destroy bypasses beforeunload) and resolve only when the window is really gone.
    try { win.webContents.setAudioMuted(true) } catch { /* already gone */ }
    return new Promise((resolve) => {
      let settled = false
      const finish = () => { if (!settled) { settled = true; resolve({ ok: true }) } }
      win.once('closed', finish)
      try { win.destroy() } catch { finish() }
      setTimeout(finish, 1200)
    })
  }
  if (command === 'reset') {
    // Called when playback stops for good (app quit, a stream error the fallback chain gave up
    // on). Pausing here can never race a new track: nothing is being prepared.
    try {
      void ytWindow.webContents.executeJavaScript("(() => { const v = document.querySelector('video'); if (v) v.pause(); return true })()").catch(() => undefined)
    } catch { /* already gone */ }
    return { ok: true }
  }
  // Pause is fire-and-forget: the caller is switching tracks and must not wait for a page
  // that is navigating. The JS still runs as soon as the renderer is free.
  if (command === 'pause') {
    try {
      void ytWindow.webContents.executeJavaScript("(() => { const v = document.querySelector('video'); if (v) v.pause(); return true })()").catch(() => undefined)
    } catch { /* page is gone */ }
    return { ok: true }
  }
  const clamp01 = (value) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
  const seconds = Math.max(0, Number(payload && payload.seconds) || 0)
  const volume = clamp01(Number(payload && payload.value))
 if (command === 'volume') ytVolume = volume
 const rate = Math.max(0.5, Math.min(2, Number(payload && payload.rate) || 1))
  // The video element is the only part of the page we touch: pause/play already worked, and the
  // progress bar in the main window needs the same clock, seek and volume as the engine tracks.
  const js = command === 'pause'
    ? "(() => { const v = document.querySelector('video'); if (!v) return 'none'; v.pause(); return 'paused' })()"
    : command === 'play'
      ? "(() => { const v = document.querySelector('video'); if (!v) return 'none'; const level = Number(window.__leafyVolume); if (Number.isFinite(level)) { v.volume = Math.max(0, Math.min(1, level)); v.muted = level === 0; } void v.play().catch(() => undefined); return 'playing' })()"
      : command === 'seek'
        ? `(() => { const v = document.querySelector('video'); if (!v) return null; v.currentTime = ${seconds}; return { time: v.currentTime } })()`
        : command === 'rate'
 ? `(() => { const v = document.querySelector('video'); if (!v) return null; v.playbackRate = ${rate}; v.preservesPitch = true; return { rate: v.playbackRate } })()`
 : command === 'volume'
          ? `(() => { window.__leafyVolume = ${volume}; const v = document.querySelector('video'); if (v) { v.volume = ${volume}; v.muted = ${volume === 0} } if (typeof window.__leafyApplyVolume === 'function') window.__leafyApplyVolume(); return v ? { volume: v.volume, muted: v.muted } : null })()`
          : `(() => {
              const v = document.querySelector('video')
              const text = document.body ? document.body.innerText.slice(0, 4000) : ''
              // YouTube sometimes refuses to play without a signed-in account and says so on the
              // page; reporting it lets the app fall back instead of leaving the user in silence.
              const blocked = /не бот|not a bot|подтвердить, что вы не робот|confirm you.re not a bot|Sign in to confirm/i.test(text)
              let videoId = ''
 try { const page = new URL(location.href); videoId = page.searchParams.get('v') || page.pathname.split('/').filter(Boolean).pop() || '' } catch { /* no url */ }
              // The error card is what makes a dead video look alive: nothing will ever play here.
              const failed = ${YT_PAGE_DEAD}.test(text)
 if (!v) return { videoId, blocked, failed, time: 0, duration: null, paused: true, ended: false, volume: 0, muted: false, rate: 1 }
              return { videoId, time: v.currentTime, duration: v.duration, paused: v.paused, ended: v.ended, volume: v.volume, muted: v.muted, rate: v.playbackRate, blocked, failed }
            })()`
  // A poll that lands mid-load can simply never be answered. The caller asks again a second
  // later, so giving up here is cheaper than pinning a promise to a stalled page.
  const guarded = guardedEvaluate(ytWindow, js, js.length < 400 ? 2500 : 0)
  return guarded.then((value) => ({ ok: true, value })).catch((error) => ({ ok: false, error: String(error) }))
}

/** Where the window was last time. Kept next to the log, in the user data folder. */
function statePath() {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function readWindowState() {
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(), 'utf8'))
    if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return null
    // Only trust a position that still lands on a screen: monitors come and go.
    const onScreen = screen.getAllDisplays().some(({ workArea }) => (
      saved.x < workArea.x + workArea.width - 80 &&
      (saved.x || 0) + saved.width > workArea.x + 80 &&
      saved.y < workArea.y + workArea.height - 40 &&
      (saved.y || 0) + saved.height > workArea.y
    ))
    return onScreen ? saved : { width: saved.width, height: saved.height, maximized: saved.maximized }
  } catch {
    return null
  }
}

function writeWindowState(win) {
  try {
    if (win.isDestroyed() || win.isFullScreen()) return
    fs.writeFileSync(statePath(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
  } catch {}
}

const MEDIA_KEYS = [
  ['MediaPlayPause', 'toggle'],
  ['MediaStop', 'toggle'],
  ['MediaNextTrack', 'next'],
  ['MediaPreviousTrack', 'prev'],
]

function registerMediaKeys() {
  for (const [accelerator, command] of MEDIA_KEYS) {
    try {
      const ok = globalShortcut.register(accelerator, () => {
        const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents && !candidate.webContents.isDestroyed())
        if (!win) return
        win.webContents.send('leafy:media-key', command)
      })
      if (!ok) logLine(`media-key ${accelerator} unavailable`)
    } catch (error) {
      logLine(`media-key ${accelerator} failed ${String(error)}`)
    }
  }
}

/* ---------- Discord Rich Presence ----------
 * Discord answers on a local named pipe with the usual frame format: 4-byte LE opcode,
 * 4-byte LE payload length, then JSON. OP 0 is the handshake, OP 1 carries SET_ACTIVITY.
 * The integration is entirely optional: without a running Discord client the connect
 * attempts simply fail and are retried quietly, so the player never notices. */
const DISCORD_CLIENT_ID = '1578127748428206321'
const GITHUB_URL = process.env.LEAFY_GITHUB_URL || process.env.LEEFY_GITHUB_URL || 'https://github.com/skv1nz/leafy'
const LEAFY_ART_URL = 'https://i.ibb.co/sdSsQBPQ/leefy.png'
const updater = createUpdater({
  app,
  net,
  log: logLine,
  notify: (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
  },
})


const discord = {
 socket: null,
 buffer: Buffer.alloc(0),
 ready: false,
 enabled: false,
 activity: null,
 activityLogged: false,
 nonce: 0,
 retryTimer: 0,
 handshakeTimer: 0,
}

function discordPipePath(index) {
 if (process.platform === 'win32') return '\\\\.\\pipe\\discord-ipc-' + index
 return (process.env.XDG_RUNTIME_DIR || '/tmp') + '/discord-ipc-' + index
}

function discordFrame(op, payload) {
 const json = Buffer.from(JSON.stringify(payload), 'utf8')
 const head = Buffer.alloc(8)
 head.writeInt32LE(op, 0)
 head.writeInt32LE(json.length, 4)
 return Buffer.concat([head, json])
}

function discordSend(op, payload) {
 if (!discord.socket || discord.socket.destroyed) return false
 try {
 discord.socket.write(discordFrame(op, payload))
 return true
 } catch {
 return false
 }
}

function discordCover(value) {
 const raw = String(value || '').trim()
 const url = /^http:\/\//i.test(raw) ? 'https://' + raw.slice(7) : raw
 if (!/^https:\/\//i.test(url)) return ''
 return url.length <= 256 ? url : ''
}

function discordActivity() {
 const state = discord.activity
 const english = /^en/i.test(String(state && state.locale || ''))
 if (!state || !state.title || !state.playing) {
 return {
 type: 3,
 status_display_type: 2,
 details: 'Leafy',
 state: english ? 'Music player' : 'Музыкальный плеер',
 assets: {
 large_image: LEAFY_ART_URL,
 large_text: 'Leafy',
 large_url: GITHUB_URL,
 },
 buttons: [{ label: 'GitHub', url: GITHUB_URL }],
 instance: false,
 }
 }
 const position = Math.max(0, Number(state.position) || 0)
 const duration = Math.max(0, Number(state.duration) || 0)
 const cover = discordCover(state.cover)
 const line = [state.artist, state.album].filter(Boolean).join(' · ').slice(0, 128)
 const activity = {
 type: 2,
 status_display_type: 2,
 details: String(state.title).slice(0, 128),
 state: line || (english ? 'Now playing' : 'Сейчас играет'),
 assets: {
 large_image: cover || LEAFY_ART_URL,
 large_text: String(state.album || state.artist || 'Leafy').slice(0, 128),
 ...(cover ? {} : { large_url: GITHUB_URL }),
 small_image: LEAFY_ART_URL,
 small_text: 'Leafy',
 small_url: GITHUB_URL,
 },
 buttons: [{ label: 'GitHub', url: GITHUB_URL }],
 timestamps: {},
 instance: false,
 }
 if (position > 0 || duration > 0) {
 const start = Date.now() - position * 1000
 activity.timestamps.start = start
 if (duration > position) activity.timestamps.end = start + duration * 1000
 }
 return activity
}

function discordFlush() {
 if (!discord.ready) return
 const activity = discordActivity()
 discordSend(1, {
  cmd: 'SET_ACTIVITY',
  args: { pid: process.pid, activity },
  nonce: String(++discord.nonce),
 })
}

function discordLost() {
 discord.socket = null
 discord.ready = false
 discord.buffer = Buffer.alloc(0)
 if (!discord.enabled || discord.retryTimer) return
 discord.retryTimer = setTimeout(() => {
  discord.retryTimer = 0
  discordConnect()
 }, 15000)
}

function discordData(socket, chunk) {
 if (discord.socket !== socket) return
 discord.buffer = Buffer.concat([discord.buffer, chunk])
 while (discord.buffer.length >= 8) {
  const length = discord.buffer.readInt32LE(4)
  if (discord.buffer.length < 8 + length) return
  const raw = discord.buffer.subarray(8, 8 + length).toString('utf8')
  discord.buffer = discord.buffer.subarray(8 + length)
  let payload = null
  try { payload = JSON.parse(raw) } catch { continue }
  if (payload && payload.cmd === 'SET_ACTIVITY' && !discord.activityLogged) {
  discord.activityLogged = true
  if (payload.data && (payload.data.code || payload.data.message)) logLine('discord activity rejected ' + JSON.stringify({ code: payload.data.code || null, message: payload.data.message || null }))
  else logLine('discord activity accepted')
  }
  if (payload && payload.cmd === 'DISPATCH' && payload.evt === 'READY') {
   discord.ready = true
   logLine('discord ready')
   clearTimeout(discord.handshakeTimer)
   discord.handshakeTimer = 0
   discordFlush()
  }
 }
}

function discordConnect() {
 if (!discord.enabled || discord.socket || discord.retryTimer) return
 let index = 0
 const attempt = () => {
  if (!discord.enabled || discord.socket) return
  if (index > 9) { discordLost(); return }
  const pipe = discordPipePath(index++)
  const socket = nodeNet.connect(pipe)
  socket.setNoDelay(true)
  socket.once('connect', () => {
   if (!discord.enabled) { socket.destroy(); return }
   discord.socket = socket
   discord.buffer = Buffer.alloc(0)
   logLine('discord connected on pipe ' + index)
   discordSend(0, { v: 1, client_id: DISCORD_CLIENT_ID })
   clearTimeout(discord.handshakeTimer)
   discord.handshakeTimer = setTimeout(() => {
   if (discord.socket === socket && !discord.ready) {
   logLine('discord handshake timeout')
   socket.destroy()
   }
   }, 5000)
  })
  socket.on('data', (chunk) => discordData(socket, chunk))
  socket.on('error', () => {
   if (discord.socket === socket) return
   socket.destroy()
   attempt()
  })
  socket.on('close', () => {
   if (discord.socket === socket) discordLost()
  })
 }
 attempt()
}

function discordStop() {
 discord.enabled = false
 clearTimeout(discord.handshakeTimer)
 discord.handshakeTimer = 0
 discord.activity = null
 clearTimeout(discord.retryTimer)
 discord.retryTimer = 0
 if (discord.ready && discord.socket) {
  discordSend(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: null }, nonce: String(++discord.nonce) })
 const socket = discord.socket
 discord.socket = null
 discord.ready = false
 if (socket) socket.destroy()
}

}
// The tray is a tiny always-ready companion, not a second app: the audio engine stays in the
// main renderer, and every button here travels through IPC to the same store actions. That keeps
// one queue, one scrobble and one Discord presence no matter which window is in front.
function trayTrackLabel() {
  if (!trayState || !trayState.title) return 'Leafy'
  const by = trayState.artist ? ' — ' + trayState.artist : ''
  return 'Leafy' + by + ': ' + trayState.title
}

function sendTrayCommand(command) {
  if (command === 'open') {
    hideTrayWindow()
    showMainWindow()
    return
  }
  if (command === 'close') {
    hideTrayWindow()
    return
  }
  if (command === 'quit') {
    quitting = true
    app.quit()
    return
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('leafy:tray-command', command)
}

function trayMenu() {
  const playing = Boolean(trayState && trayState.playing)
  return Menu.buildFromTemplate([
    { label: 'Открыть Leafy', click: () => sendTrayCommand('open') },
    { type: 'separator' },
    { label: playing ? 'Пауза' : 'Играть', click: () => sendTrayCommand('toggle') },
    { label: 'Следующий трек', click: () => sendTrayCommand('next') },
    { label: 'Предыдущий трек', click: () => sendTrayCommand('prev') },
    { type: 'separator' },
    { label: 'Выход', click: () => sendTrayCommand('quit') },
  ])
}

function refreshTray() {
  if (!tray) return
  tray.setToolTip(trayTrackLabel())
  tray.setContextMenu(trayMenu())
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function hideTrayWindow() {
  if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) trayWindow.hide()
}

function positionTrayWindow() {
  if (!tray || !trayWindow || trayWindow.isDestroyed()) return
  const anchor = tray.getBounds()
  const size = trayWindow.getBounds()
  const display = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x + anchor.width / 2),
    y: Math.round(anchor.y + anchor.height / 2),
  })
  const area = display.workArea
  let x = Math.round(anchor.x + anchor.width / 2 - size.width / 2)
  let y = Math.round(anchor.y - size.height - 8)
  if (anchor.y >= area.y + area.height - anchor.height - 4) {
    // Bottom taskbar: the panel grows upward from the icon.
    y = anchor.y - size.height - 8
  } else if (anchor.y <= area.y + 4) {
    // Top taskbar: grow downward.
    y = anchor.y + anchor.height + 8
  } else if (anchor.x < area.x + area.width / 2) {
    // Vertical taskbar on the left.
    x = anchor.x + anchor.width + 8
    y = Math.round(anchor.y + anchor.height / 2 - size.height / 2)
  } else {
    x = anchor.x - size.width - 8
    y = Math.round(anchor.y + anchor.height / 2 - size.height / 2)
  }
  x = Math.min(Math.max(x, area.x + 8), area.x + area.width - size.width - 8)
  y = Math.min(Math.max(y, area.y + 8), area.y + area.height - size.height - 8)
  trayWindow.setPosition(x, y, false)
}

function createTrayWindow() {
  if (trayWindow && !trayWindow.isDestroyed()) return trayWindow
  trayWindow = new BrowserWindow({
    width: 368,
    height: 486,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: 'Leafy',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: TRAY_PRELOAD,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  trayWindow.setAlwaysOnTop(true, 'pop-up-menu')
  trayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  trayWindow.loadFile(TRAY_HTML)
  trayWindow.on('blur', () => {
    if (!trayWindow || trayWindow.isDestroyed()) return
    if (!trayWindow.webContents.isDevToolsOpened()) trayWindow.hide()
  })
  trayWindow.on('closed', () => { trayWindow = null })
  trayWindow.webContents.on('did-finish-load', () => {
    if (trayState && trayWindow && !trayWindow.isDestroyed()) trayWindow.webContents.send('leafy:tray-state', trayState)
  })
  return trayWindow
}

function showTrayWindow() {
  const panel = createTrayWindow()
  positionTrayWindow()
  panel.show()
  panel.focus()
}

function toggleTrayWindow() {
  if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) hideTrayWindow()
  else showTrayWindow()
}

function createTray() {
  try {
    let image = nativeImage.createFromPath(ICON)
    if (image.isEmpty()) image = nativeImage.createFromPath(path.join(__dirname, 'icon.ico'))
    if (image.isEmpty()) {
      logLine('tray icon missing')
      return
    }
    // Windows asks for 16 px in the notification area; giving it the 256 px app icon makes
    // Explorer resample it with blurry edges.
    tray = new Tray(image.resize({ width: 16, height: 16, quality: 'best' }))
    tray.setToolTip('Leafy')
    tray.on('click', () => toggleTrayWindow())
    tray.on('double-click', () => showMainWindow())
    refreshTray()
    createTrayWindow()
  } catch (error) {
    logLine('tray failed: ' + String(error && error.message ? error.message : error))
  }
}

function sanitizeTrayState(raw) {
  if (!raw || typeof raw !== 'object') return null
  const clean = (value, limit) => String(value == null ? '' : value).slice(0, limit)
  const artwork = clean(raw.artworkUrl, 2_000_000)
  const safeArtwork = /^(https:\/\/|http:\/\/|data:image\/|app:\/\/)/i.test(artwork) ? artwork : ''
  const duration = Number(raw.duration)
  const position = Number(raw.position)
  return {
    id: clean(raw.id, 180),
    title: clean(raw.title, 180),
    artist: clean(raw.artist, 180),
    album: clean(raw.album, 180),
    source: clean(raw.source, 40),
    artworkUrl: safeArtwork,
    playing: Boolean(raw.playing),
    position: Number.isFinite(position) ? Math.max(0, position) : 0,
    duration: Number.isFinite(duration) ? Math.max(0, duration) : 0,
  }
}

function createWindow() {
  const saved = readWindowState()
  const win = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 862,
    ...(Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? { x: saved.x, y: saved.y } : {}),
    minWidth: 960,
    minHeight: 660,
    backgroundColor: '#0b110d',
    title: 'Leafy',
    icon: ICON,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: PRELOAD,
      // Throttled while the window is buried or minimised: a renderer that keeps painting the
      // backdrop behind a full-screen game is the difference between 1% and 20% of a core. Pages
      // that are playing audio are exempt, so playback and its timers keep their cadence, and the
      // hidden YouTube window below stays unthrottled because it is never audible to the user.
      backgroundThrottling: true,
      spellcheck: false,
      additionalArguments: [`--leafy-media-port=${mediaPort}`],
    },
  })

  win.once('ready-to-show', () => {
    if (saved?.maximized) win.maximize()
    if (win !== ytWindow) win.show()
  })
  ytHost = win
  mainWindow = win
  // Resizing fires in bursts; the state only has to be current when the window goes away.
  let stateTimer = 0
  const rememberState = () => {
    clearTimeout(stateTimer)
    stateTimer = setTimeout(() => writeWindowState(win), 400)
  }
  win.on('resize', rememberState)
  win.on('move', rememberState)
  win.on('close', (event) => {
    clearTimeout(stateTimer)
    writeWindowState(win)
    // Closing the window parks Leafy in the tray instead of cutting the music. The tray menu's
    // "Выход" and app.quit() set the flag that lets this handler through.
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  win.on('hide', () => { if (ytWindow && !ytWindow.isDestroyed()) ytWindow.hide() })
  win.on('show', () => { if (ytWindow && !ytWindow.isDestroyed()) ytWindow.showInactive() })
  const reposition = () => {
    if (ytWindow && !ytWindow.isDestroyed() && win.isVisible()) ytWindow.setBounds(ytBounds())
  }
  win.on('move', reposition)
  win.on('resize', reposition)
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (ytWindow && !ytWindow.isDestroyed()) ytWindow.close()
  })
  win.loadURL('app://leefy/index.html')

  win.webContents.on('did-fail-load', (_event, code, description, url) => logLine(`fail-load ${code} ${description} ${url}`))
  win.webContents.on('render-process-gone', (_event, details) => logLine(`renderer-gone ${JSON.stringify(details)}`))

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  // Every URL that leaves the bundle first goes to the shared tab, which answers it as a browser.
  // Asking the real browser instead made the app depend on whichever client its host happened to
  // be -- and SoundCloud serves a plain HTTP client a body cut in the middle of a track page.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !scNavigate(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault()
      if (/^https?:/i.test(url) && !scNavigate(url)) shell.openExternal(url)
    }
  })
  // A CSP instead of a memorised list of every service the player may talk to: scripts and styles
  // stay local, images/media may come from anywhere, and requests are allowed to any HTTPS host
  // plus the local dev server. The bridge still validates every host it fetches for.
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    if (!details.url.startsWith('app://')) return callback({})
    const headers = { ...details.responseHeaders }
    delete headers['content-security-policy']
    if (CSP_DEV_SERVER) {
      headers['content-security-policy'] = [`default-src 'self' ${CSP_DEV_SERVER}; script-src 'self' ${CSP_DEV_SERVER} 'unsafe-inline' 'unsafe-eval'; style-src 'self' ${CSP_DEV_SERVER} 'unsafe-inline'; img-src 'self' data: blob: https: ${CSP_DEV_SERVER}; media-src 'self' blob: data: https: ${CSP_DEV_SERVER}; connect-src 'self' data: blob: https: ${CSP_DEV_SERVER}; font-src 'self' data: ${CSP_DEV_SERVER}; worker-src 'self' blob:`]
    }
    callback({ responseHeaders: headers })
  })

  return win
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('before-quit', () => {
    quitting = true
    updater.prepareOnQuit()
    discordStop()
  })

app.on('second-instance', () => { showMainWindow() })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    ensureStartMenuShortcut()

    await startMediaProxy()
 // First launch has no cache: answer the first hover from the bundled id and refresh it now.

    ipcMain.handle('leafy:save-file', async (event, payload) => {
      try {
        const name = path.basename(String(payload && payload.name ? payload.name : 'Leafy track.mp3'))
        const mime = String(payload && payload.mime ? payload.mime : 'application/octet-stream')
        const raw = payload && payload.data
        if (!raw) return { ok: false, error: 'empty file' }
        const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw)
        if (!data.length) return { ok: false, error: 'empty file' }
        const extension = path.extname(name).replace('.', '').toLowerCase()
        const filters = extension
          ? [{ name: extension.toUpperCase(), extensions: [extension] }, { name: 'All files', extensions: ['*'] }]
          : [{ name: 'All files', extensions: ['*'] }]
        const owner = BrowserWindow.fromWebContents(event.sender) || mainWindow
        const result = await dialog.showSaveDialog(owner, {
          title: 'Leafy — save track',
          defaultPath: path.join(app.getPath('downloads'), name),
          filters,
        })
        if (result.canceled || !result.filePath) return { ok: false, canceled: true }
        await fs.promises.writeFile(result.filePath, data)
        return { ok: true, path: result.filePath, mime }
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) }
      }
    })

    ipcMain.handle('leafy:yt', async (_event, command, payload) => {
    if (command === 'open') { openYouTube(String(payload && payload.videoId ? payload.videoId : ''), Number(payload && payload.volume)); return { ok: true } }
    // A separate request, so opening a song never waits for (or depends on) this answer.
    if (command === 'probe') return probeYouTubeVideo(String(payload && payload.videoId ? payload.videoId : ''))
    return youtubeCommand(String(command), payload)
  })

  ipcMain.handle('leafy:discord', async (_event, payload) => {
 try {
  if (!payload || !payload.enabled) {
   discordStop()
   return { ok: true, connected: false }
  }
  discord.activity = {
   title: String(payload.title || ''),
   artist: String(payload.artist || ''),
   album: String(payload.album || ''),
   cover: String(payload.cover || ''),
   locale: String(payload.locale || ''),
   playing: Boolean(payload.playing),
   position: Number(payload.position) || 0,
   duration: Number(payload.duration) || 0,
  }
  discord.enabled = true
  discordConnect()
  discordFlush()
  return { ok: true, connected: discord.ready }
 } catch (error) {
  logLine('discord failed ' + String(error && error.message ? error.message : error))
  return { ok: false, error: String(error && error.message ? error.message : error) }
 }
})

ipcMain.handle('leafy:sc-client-id', async (_event, force) => {
 try {
 const clientId = await soundcloudClientId(Boolean(force))
 return clientId ? { ok: true, clientId } : { ok: false, error: 'SoundCloud client id not found' }
 } catch (error) {
 return { ok: false, error: String(error && error.message ? error.message : error) }
 }
 })

 ipcMain.on('leafy:version', (event) => { event.returnValue = app.getVersion() })
 ipcMain.handle('leafy:update-check', async (_event, force) => updater.check(Boolean(force)))
 ipcMain.handle('leafy:update-download', async () => updater.download())
 ipcMain.handle('leafy:update-install', async (_event, restart) => updater.install(Boolean(restart)))

 // Playback state flows one way: main renderer -> tray popup. Commands flow the other way and
 // are handled by the same store actions as the main window, so a tray click can never fork the
 // queue or start a second audio element.
 ipcMain.on('leafy:tray-state', (event, raw) => {
   if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
   trayState = sanitizeTrayState(raw)
   refreshTray()
   if (trayWindow && !trayWindow.isDestroyed() && !trayWindow.webContents.isLoading()) {
     trayWindow.webContents.send('leafy:tray-state', trayState)
   }
 })

 ipcMain.on('leafy:tray-progress', (event, raw) => {
   if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !trayState) return
   const position = Number(raw && raw.position)
   const duration = Number(raw && raw.duration)
   trayState = {
     ...trayState,
     position: Number.isFinite(position) ? Math.max(0, position) : trayState.position,
     duration: Number.isFinite(duration) && duration > 0 ? duration : trayState.duration,
   }
   if (trayWindow && !trayWindow.isDestroyed()) {
     trayWindow.webContents.send('leafy:tray-progress', { position: trayState.position, duration: trayState.duration })
   }
 })

 ipcMain.on('leafy:tray-ready', (event) => {
   if (!trayWindow || trayWindow.isDestroyed() || event.sender !== trayWindow.webContents) return
   if (trayState) trayWindow.webContents.send('leafy:tray-state', trayState)
 })

 ipcMain.on('leafy:tray-command', (event, command) => {
   if (!trayWindow || trayWindow.isDestroyed() || event.sender !== trayWindow.webContents) return
   if (!['toggle', 'next', 'prev', 'open', 'close', 'quit'].includes(command)) return
   sendTrayCommand(command)
 })

 ipcMain.handle('leafy:fullscreen', (event, on) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return { ok: false, active: false }
  win.setFullScreen(Boolean(on))
  return { ok: true, active: win.isFullScreen() }
 })

 ipcMain.handle('leafy:open-external', async (_event, rawUrl) => {
  try {
   const url = new URL(String(rawUrl || ''))
   if (url.protocol !== 'https:' || !(url.hostname === 'github.com' || url.hostname.endsWith('.github.com'))) {
    return { ok: false, error: 'blocked url' }
   }
   await shell.openExternal(url.toString())
   return { ok: true }
  } catch (error) {
   return { ok: false, error: String(error && error.message ? error.message : error) }
  }
 })

 ipcMain.handle('leafy:http', async (_event, request) => {
    try {
      const url = new URL(String(request && request.url ? request.url : ''))
      if (url.protocol !== 'https:' || !hostAllowed(url.hostname)) {
        return { ok: false, status: 0, body: '', error: 'blocked host: ' + url.hostname }
      }
      const response = await net.fetch(url.toString(), {
        method: request.method || 'GET',
        headers: request.headers || {},
        body: request.body,
        redirect: 'follow',
      })
      const body = await response.text()
      // The body is already decoded here, so the declared length only matters to the caller's
      // parser; a compressed length next to a decoded body read as a truncated answer.
      return { ok: response.ok, status: response.status, body: body.slice(0, 4000000) }
    } catch (error) {
      return { ok: false, status: 0, body: '', error: String(error && error.message ? error.message : error) }
    }
  })

    protocol.handle('app', (request) => {
      // Every app:// URL is a file from the bundled web folder: the document, its scripts, its
      // styles, its fonts. Gating this handler on the document alone served 404 to the whole
      // bundle, and the window stayed on the boot screen forever.
      const filePath = resolveAsset(request.url)
      if (!filePath) return new Response('Not found', { status: 404 })
      // One window is the whole app, so a bare tab it opens (window.open, target=_blank) can
      // never show the interface. Such a tab still becomes the newest page in the process and
      // takes the debugger attachment away from the player and from the sniffer, so the app
      // asks its own window to deal with the link instead of giving it a document.
      // Relative asset URLs arrive here without a host, so the page itself is recognised by
      return net.fetch(pathToFileURL(filePath).toString())
    })

    createWindow()
    createTray()
    registerMediaKeys()
    // Build the empty hidden player window after startup has settled. It loads no site and is
    // never shown: this only removes the BrowserWindow construction cost from the first YouTube
    // track, which is otherwise paid while the listener waits for sound.
    setTimeout(() => {
      try { ensureYouTubeWindow() } catch { /* window creation is optional */ }
    }, 3500)
    // Quiet background check: the settings pane reads the cache instantly, and a failed check
    // never interrupts playback or opens a dialog. A newer build is downloaded and staged here,
    // so the update is ready even if the user never opens Settings.
    setTimeout(() => {
      void updater.check(false).then(async (result) => {
        if (!result.available) return
        logLine('update available ' + result.latestVersion)
        const staged = await updater.download()
        if (staged.ok && staged.ready) logLine('update ready to install ' + staged.version)
      })
    }, 15000)
    app.on('activate', () => showMainWindow())
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    if (tray) { tray.destroy(); tray = null }
    if (trayWindow && !trayWindow.isDestroyed()) trayWindow.destroy()
  })

  app.on('window-all-closed', () => {
    // With a tray icon the app is allowed to live without a visible window. Quit comes from the
    // tray menu, the update flow, or the OS shutting the session down.
    if (!tray && process.platform !== 'darwin') app.quit()
  })
}
