'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFile, execFileSync } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)

// The website is the primary update channel. Keeping the manifest next to the portable
// archive means a portable install and a running copy receive the same build from the same
// place; GitHub is only a source mirror for development.
// The player moved from Leafy to Leafy, and the project page moved with it. Both addresses are
// accepted and probed in order, so a copy installed under either name keeps finding updates.
const SITE_PRIMARY = 'https://skv1nz.github.io/leafy/'
const SITE_LEGACY = 'https://skv1nz.github.io/leefy/'
const SITE_MANIFESTS = [SITE_PRIMARY + 'updates/latest.json', SITE_LEGACY + 'updates/latest.json']
const DEFAULT_SITE = SITE_PRIMARY
const DEFAULT_MANIFEST = SITE_MANIFESTS[0]
const UPDATE_TTL = 30 * 60 * 1000
const MAX_ARCHIVE = 32 * 1024 * 1024
const ALLOW_LOCAL = process.env.LEAFY_UPDATE_ALLOW_LOCAL === '1' || process.env.LEEFY_UPDATE_ALLOW_LOCAL === '1'
const ALLOW_DEV = process.env.LEAFY_UPDATE_ALLOW_DEV === '1' || process.env.LEEFY_UPDATE_ALLOW_DEV === '1'

function versionParts(value) {
  return String(value || '')
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10) || 0)
}

function normalizeVersion(value) {
  const clean = String(value || '').replace(/^v/i, '').trim()
  return /^\d+(?:\.\d+){1,3}$/.test(clean) ? clean.split('.').slice(0, 3).join('.') : ''
}

function versionIsNewer(latest, current) {
  const a = versionParts(latest)
  const b = versionParts(current)
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true
    if (a[i] < b[i]) return false
  }
  return false
}

function allowedEndpoint(raw) {
  let url
  try { url = new URL(String(raw || '')) } catch { return false }
  if (url.protocol === 'https:' && url.hostname === 'skv1nz.github.io'
    && (url.pathname.startsWith('/leafy/') || url.pathname.startsWith('/leefy/'))) return true
  if (ALLOW_LOCAL && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return true
  return false
}

function resolveEndpoint(raw, base) {
  let url
  try { url = new URL(String(raw || ''), base) } catch { return '' }
  return allowedEndpoint(url.toString()) ? url.toString() : ''
}

function parseJson(text) {
  return JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
}

function readJsonSync(file) {
  try { return parseJson(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function createUpdater({ app, net, log, notify }) {
  // A test manifest replaces the list; otherwise the site paths are tried in order.
  const manifestOverride = process.env.LEAFY_UPDATE_MANIFEST || process.env.LEEFY_UPDATE_MANIFEST
  const manifestUrls = manifestOverride ? [manifestOverride] : SITE_MANIFESTS
  let cache = { at: 0, value: null }
  let inFlight = null
  let helperStarted = false

  const updatesDir = () => path.join(app.getPath('userData'), 'updates')
  const pendingPath = () => path.join(updatesDir(), 'pending.json')
  const archivePath = (version) => path.join(updatesDir(), `Leafy-${version}-app.zip`)
  const stagePath = (version) => path.join(updatesDir(), `stage-${version}`)
  const targetPath = () => path.join(path.dirname(process.execPath), 'resources', 'app')
  const logLine = (message) => { try { log(message) } catch { /* logging is best effort */ } }

  function sendProgress(payload) {
    try { if (typeof notify === 'function') notify('leafy:update-progress', payload) } catch { /* window may be gone */ }
  }

  async function readPending() {
    const pending = readJsonSync(pendingPath())
    if (!pending || !pending.version || !pending.stage || !pending.target) return null
    return pending
  }

  function pendingIsLocal(pending) {
    if (!pending) return false
    const stageRoot = path.resolve(updatesDir()) + path.sep
    const stage = path.resolve(String(pending.stage || ''))
    return stage.startsWith(stageRoot) && path.resolve(String(pending.target || '')) === path.resolve(targetPath())
  }

  async function validStage(version, sha256) {
    const pending = await readPending()
    if (pendingIsLocal(pending) && (!sha256 || pending.sha256 === sha256) && pending.version === version) {
      if (await stageLooksValid(pending.stage, version)) return pending
    }
    return null
  }

  async function stageLooksValid(stage, version) {
    try {
      const pkg = parseJson(await fs.promises.readFile(path.join(stage, 'package.json'), 'utf8'))
      if (normalizeVersion(pkg.version) !== version) return false
      await fs.promises.access(path.join(stage, 'main.js'))
      await fs.promises.access(path.join(stage, 'preload.js'))
      const index = await fs.promises.readFile(path.join(stage, 'web', 'index.html'), 'utf8')
      // A manifest is cheap to publish and a build is not: a stale or half-copied index.html that
      // points at a bundle missing from the package left the window on the boot screen. Every
      // script and style the document asks for has to travel with it.
      const assets = [...index.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((match) => match[1])
      for (const asset of assets) await fs.promises.access(path.join(stage, 'web', asset))
      return true
    } catch { return false }
  }

  // Both project paths are probed: the site moved from /leefy/ to /leafy/ with the rename, and
  // an installed copy should not care which one its manifest was built against.
  async function loadManifest() {
    let failure = null
    for (const candidate of manifestUrls) {
      try {
        const url = new URL(candidate)
        url.searchParams.set('t', String(Date.now()))
        if (!allowedEndpoint(url.toString())) throw new Error('update manifest is not on the Leafy site')
        const response = await net.fetch(url.toString(), {
          headers: { 'User-Agent': 'Leafy-Updater', 'Cache-Control': 'no-cache' },
          redirect: 'follow',
        })
        if (!response.ok) throw new Error(`manifest HTTP ${response.status}`)
        const text = await response.text()
        if (text.length > 200000) throw new Error('update manifest is too large')
        const data = JSON.parse(text)
        const latestVersion = normalizeVersion(data.version)
        if (!latestVersion) throw new Error('update manifest has no version')
        if (String(data.kind || 'app') !== 'app') throw new Error('unsupported update package')
        const rawDownload = resolveEndpoint(data.downloadUrl, url.toString())
        if (!rawDownload) throw new Error('update download is not on the Leafy site')
        const sha256 = String(data.sha256 || '').toLowerCase()
        if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('update manifest has no SHA-256')
        const size = Number(data.size)
        if (!Number.isFinite(size) || size < 10000 || size > MAX_ARCHIVE) throw new Error('update package size is invalid')
        return { data, latestVersion, rawDownload, sha256, size }
      } catch (error) {
        failure = error
      }
    }
    throw failure || new Error('update manifest is unavailable')
  }

  async function check(force = false) {
    const currentVersion = app.getVersion()
    if (!app.isPackaged && !ALLOW_DEV) {
      return { ok: true, configured: false, currentVersion, available: false }
    }
    if (!force && cache.value && Date.now() - cache.at < UPDATE_TTL) return cache.value
    try {
      const { data, latestVersion, rawDownload, sha256, size } = await loadManifest()
      const available = versionIsNewer(latestVersion, currentVersion)
      const pending = available ? await validStage(latestVersion, sha256) : null
      const value = {
        ok: true,
        configured: true,
        currentVersion,
        latestVersion: latestVersion || currentVersion,
        available,
        downloadUrl: available ? rawDownload : '',
        url: DEFAULT_SITE + '#updates',
        notes: String(data.notes || '').slice(0, 4000),
        publishedAt: String(data.publishedAt || ''),
        size: available ? size : 0,
        sha256: available ? sha256 : '',
        ready: Boolean(pending),
        downloaded: Boolean(pending),
        checkedAt: Date.now(),
      }
      cache = { at: Date.now(), value }
      return value
    } catch (error) {
      logLine('update check failed: ' + (error && error.message ? error.message : String(error)))
      return {
        ok: false,
        configured: true,
        currentVersion,
        available: false,
        error: error && error.message ? error.message : String(error),
      }
    }
  }

  async function canWriteTarget(target) {
    if (!app.isPackaged && !ALLOW_DEV) throw new Error('updates are disabled in development')
    const pkg = path.join(target, 'package.json')
    await fs.promises.access(pkg, fs.constants.R_OK)
    const probe = path.join(target, `.leafy-write-${process.pid}`)
    await fs.promises.writeFile(probe, '')
    await fs.promises.unlink(probe)
  }

  async function downloadArchive(status) {
    const file = archivePath(status.latestVersion)
    try {
      const stat = await fs.promises.stat(file)
      if (stat.size === status.size) {
        const cachedHash = await hashFile(file)
        if (cachedHash === status.sha256) return file
      }
    } catch { /* download it below */ }
    sendProgress({ phase: 'download', version: status.latestVersion, received: 0, total: status.size, percent: 0 })
    const response = await net.fetch(status.downloadUrl, {
      headers: { 'User-Agent': 'Leafy-Updater', 'Cache-Control': 'no-cache' },
      redirect: 'follow',
    })
    if (!response.ok) throw new Error(`download HTTP ${response.status}`)
    const headerSize = Number(response.headers.get('content-length')) || 0
    const total = headerSize || status.size
    if (total > MAX_ARCHIVE) throw new Error('download is too large')
    const reader = response.body && response.body.getReader ? response.body.getReader() : null
    if (!reader) {
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > MAX_ARCHIVE) throw new Error('download is too large')
      return writeArchive(file, buffer, status)
    }
    const chunks = []
    let received = 0
    let lastProgress = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      received += chunk.length
      if (received > MAX_ARCHIVE) throw new Error('download is too large')
      chunks.push(chunk)
      const now = Date.now()
      if (now - lastProgress > 120) {
        lastProgress = now
        sendProgress({
          phase: 'download',
          version: status.latestVersion,
          received,
          total,
          percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0,
        })
      }
    }
    return writeArchive(file, Buffer.concat(chunks), status)
  }

  async function writeArchive(file, buffer, status) {
    if (buffer.length !== status.size) throw new Error(`download size mismatch (${buffer.length} != ${status.size})`)
    const digest = crypto.createHash('sha256').update(buffer).digest('hex')
    if (digest !== status.sha256) throw new Error('download checksum mismatch')
    await fs.promises.mkdir(updatesDir(), { recursive: true })
    const part = file + '.part'
    await fs.promises.writeFile(part, buffer)
    await fs.promises.rename(part, file)
    sendProgress({ phase: 'download', version: status.latestVersion, received: buffer.length, total: buffer.length, percent: 100 })
    return file
  }

  async function extractArchive(archive, stage) {
    await fs.promises.rm(stage, { recursive: true, force: true })
    await fs.promises.mkdir(stage, { recursive: true })
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const tar = path.join(systemRoot, 'System32', 'tar.exe')
    try {
      await execFileAsync(tar, ['-xf', archive, '-C', stage], {
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
      })
    } catch (tarError) {
      const quote = (value) => String(value).replace(/'/g, "''")
      const script = `Expand-Archive -LiteralPath '${quote(archive)}' -DestinationPath '${quote(stage)}' -Force`
      await execFileAsync(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
      ], { windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
    }
  }

  function helperScript(pending, relaunch) {
    const q = (value) => String(value).replace(/'/g, "''")
    return `$ErrorActionPreference = 'Stop'
$waitPid = ${process.pid}
$target = '${q(pending.target)}'
$stage = '${q(pending.stage)}'
$exe = '${q(pending.exe)}'
$pendingFile = '${q(pendingPath())}'
$logFile = '${q(path.join(updatesDir(), 'update.log'))}'
$backup = $target + '.leafy-old'
$relaunch = ${relaunch ? 1 : 0}
function Write-Log([string]$line) {
  try { Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('s') + ' ' + $line) -Encoding utf8 } catch {}
}
try {
  while (Get-Process -Id $waitPid -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }
  Start-Sleep -Milliseconds 600
  if (-not (Test-Path (Join-Path $stage 'package.json'))) { throw 'staging folder is incomplete' }
  if (Test-Path $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  Move-Item -LiteralPath $target -Destination $backup
  try {
    New-Item -ItemType Directory -Path $target | Out-Null
    Copy-Item -Path (Join-Path $stage '*') -Destination $target -Recurse -Force
  } catch {
    Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $backup -Destination $target
    throw
  }
  Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $pendingFile -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Write-Log 'installed'
  if ($relaunch -eq 1) { Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) }
} catch {
  Write-Log ('failed: ' + $_.Exception.Message)
  if ((Test-Path $backup) -and -not (Test-Path $target)) {
    try { Move-Item -LiteralPath $backup -Destination $target } catch {}
  }
  if ($relaunch -eq 1) {
    try { Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) } catch {}
  }
} finally {
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}`
  }

  function startHelper(pending, relaunch) {
    const helper = path.join(os.tmpdir(), `Leafy-update-${pending.version}-${process.pid}.ps1`)
    fs.writeFileSync(helper, helperScript(pending, relaunch), 'utf8')
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const quote = (value) => String(value).replace(/'/g, "''")
    const commandLine = `"${ps}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${helper.replace(/"/g, '\\"')}"`
    // A plain detached child is still inside Electron's Windows job object and is killed when the
    // app exits. Win32_Process.Create starts the helper from the WMI provider instead, outside that
    // job, so it survives long enough to swap resources/app and reopen Leafy.
    const script = `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${quote(commandLine)}' }; if ($r.ReturnValue -ne 0) { throw ('Win32_Process.Create failed: ' + $r.ReturnValue) }`
    try {
      execFileSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        windowsHide: true,
        timeout: 30000,
        stdio: 'ignore',
      })
    } catch (error) {
      try { fs.unlinkSync(helper) } catch { /* leave the helper for a manual retry */ }
      throw error
    }
    helperStarted = true
    logLine('update helper started for ' + pending.version)
  }

  async function download() {
    if (inFlight) return inFlight
    inFlight = (async () => {
      const status = await check(true)
      if (!status.ok) return { ok: false, error: status.error || 'update check failed' }
      if (!status.available) return { ok: true, ready: false, upToDate: true, version: status.currentVersion }
      if (status.ready) return { ok: true, ready: true, version: status.latestVersion }
      try {
        const target = targetPath()
        await canWriteTarget(target)
        const archive = await downloadArchive(status)
        sendProgress({ phase: 'extract', version: status.latestVersion, percent: 100 })
        const stage = stagePath(status.latestVersion)
        await extractArchive(archive, stage)
        if (!(await stageLooksValid(stage, status.latestVersion))) throw new Error('downloaded package is incomplete')
        const pending = {
          version: status.latestVersion,
          sha256: status.sha256,
          stage,
          target,
          exe: process.execPath,
          createdAt: new Date().toISOString(),
        }
        await fs.promises.mkdir(updatesDir(), { recursive: true })
        await fs.promises.writeFile(pendingPath(), JSON.stringify(pending, null, 2))
        sendProgress({ phase: 'ready', version: status.latestVersion, percent: 100 })
        logLine('update staged ' + status.latestVersion)
        return { ok: true, ready: true, version: status.latestVersion }
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        logLine('update download failed: ' + message)
        sendProgress({ phase: 'error', version: status.latestVersion, percent: 0, error: message })
        return { ok: false, error: message }
      }
    })().finally(() => { inFlight = null })
    return inFlight
  }

  async function install(relaunch = true) {
    const pending = await readPending()
    if (!pendingIsLocal(pending)) return { ok: false, error: 'no downloaded update' }
    if (!(await stageLooksValid(pending.stage, pending.version))) return { ok: false, error: 'downloaded update is incomplete' }
    if (helperStarted) return { ok: true, version: pending.version, restarting: Boolean(relaunch) }
    try {
      startHelper(pending, Boolean(relaunch))
      if (relaunch) setTimeout(() => app.quit(), 250)
      return { ok: true, version: pending.version, restarting: Boolean(relaunch) }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  }

  function prepareOnQuit() {
    if (helperStarted) return
    const pending = readJsonSync(pendingPath())
    if (!pendingIsLocal(pending)) return
    try { startHelper(pending, false) } catch (error) { logLine('update helper on quit failed: ' + (error && error.message ? error.message : String(error))) }
  }

  return { check, download, install, prepareOnQuit }
}

module.exports = { createUpdater, versionIsNewer, normalizeVersion }
