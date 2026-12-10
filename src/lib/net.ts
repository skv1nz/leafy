export type NetRequest = {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
}

type NetResponse = { ok: boolean; status: number; body: string; error?: string }

export type DiscordActivity = {
 enabled: boolean
 title?: string
 artist?: string
 album?: string
 cover?: string
 playing?: boolean
 position?: number
 duration?: number
 locale?: string
}

export type UpdateStatus = {
 ok: boolean
 configured?: boolean
 currentVersion?: string
 latestVersion?: string
 available?: boolean
 /** Website-hosted app payload used by the built-in updater. */
 downloadUrl?: string
 /** Public update page; the app itself downloads from downloadUrl. */
 url?: string
 notes?: string
 publishedAt?: string
 checkedAt?: number
 size?: number
 sha256?: string
 /** The app payload is already on disk and will be applied on restart. */
 ready?: boolean
 downloaded?: boolean
 error?: string
}

export type UpdateProgress = {
 phase: 'download' | 'extract' | 'ready' | 'error'
 version?: string
 received?: number
 total?: number
 percent?: number
 error?: string
}

export type UpdateDownloadResult = {
 ok: boolean
 ready?: boolean
 upToDate?: boolean
 version?: string
 error?: string
}

type DesktopBridge = {
  desktop: boolean
  version?: string
  platform: string
  mediaPort: number
  /** Same-origin media proxy used by the browser/phone build instead of mediaPort. */
  mediaProxyBase?: string
  http: (request: NetRequest) => Promise<NetResponse>
  yt: (command: string, payload?: { videoId?: string; seconds?: number; value?: number; rate?: number; volume?: number }) => Promise<unknown>
 soundcloudClientId: (force?: boolean) => Promise<{ ok: boolean; clientId?: string; error?: string }>
 /** Discord Rich Presence; resolves with whether the local Discord pipe accepted it. */
 discord?: (payload: DiscordActivity) => Promise<{ ok: boolean; connected?: boolean; error?: string }>
  /** Compare the running build with the update manifest on the Leafy website. */
  updateCheck?: (force?: boolean) => Promise<UpdateStatus>
  /** Download and stage the app payload without leaving the player. */
  updateDownload?: () => Promise<UpdateDownloadResult>
  /** Apply a staged update; with restart=true the helper reopens Leafy. */
  updateInstall?: (restart?: boolean) => Promise<{ ok: boolean; version?: string; restarting?: boolean; error?: string }>
  onUpdateProgress?: (handler: (progress: UpdateProgress) => void) => () => void
  /** Open a verified GitHub page in the default browser. */
  openExternal?: (url: string) => Promise<{ ok: boolean; error?: string }>
  /** Native borderless full screen, used by the player overlay. */
  fullscreen?: (on: boolean) => Promise<{ ok?: boolean; active?: boolean }> 
  /** Native save dialog; used by the download button so a real file lands on disk. */
  saveFile?: (request: { name: string; mime: string; data: Uint8Array }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  onMediaKey?: (handler: (command: string) => void) => () => void
  /** Publish the playing track to the tray popup. */
  trayState?: (state: {
    id: string
    title: string
    artist: string
    album: string
    source: string
    artworkUrl?: string
    playing: boolean
    position: number
    duration: number
  }) => void
  trayProgress?: (progress: { position: number; duration: number }) => void
  /** Commands from the tray popup, already routed through the main process. */
  onTrayCommand?: (handler: (command: 'toggle' | 'next' | 'prev') => void) => () => void
}

declare global {
  interface Window {
    leafy?: Partial<DesktopBridge>
  }
}

export function isDesktop(): boolean {
  return Boolean(window.leafy && window.leafy.desktop)
}

// SoundCloud answers a plain HTTP client with a short body, and a cut track page is exactly what
// broke the fallback lookup and the snippets. The shell keeps the complete answers its own browser
// receives and serves them from the local proxy; a miss falls back to the normal bridge.
const SOUNDCLOUD_API = /^https:\/\/(api-v2|api)\.soundcloud\.com\//i
function sniffedBase(): string | undefined {
  const port = window.leafy?.mediaPort
  if (!port) return undefined
  return `http://127.0.0.1:${port}/api`
}
async function sniffedText(url: string): Promise<string | undefined> {
  if (!SOUNDCLOUD_API.test(url)) return undefined
  const base = sniffedBase()
  if (!base) return undefined
  try {
    const response = await fetch(`${base}?u=${encodeURIComponent(url)}`)
    if (!response.ok) return undefined
    const body = await response.text()
    if (!body) return undefined
    JSON.parse(body)
    return body
  } catch {
    return undefined
  }
}

export async function httpText(request: NetRequest): Promise<string> {
  const sniffed = request.method && request.method !== 'GET' ? undefined : await sniffedText(request.url)
  if (sniffed) return sniffed
  const bridge = window.leafy && window.leafy.http
  if (bridge) {
    const response = await bridge(request)
    if (response.error) throw new Error(response.error)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.body
  }
  const response = await fetch(request.url, {
    method: request.method ?? 'GET',
    headers: request.headers,
    body: request.body,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

export async function httpJson<T>(request: NetRequest): Promise<T> {
  const text = await httpText(request)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('Ответ не похож на JSON')
  }
}
