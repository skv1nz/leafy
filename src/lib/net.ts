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
 /** Direct portable archive for this platform, when the release follows the usual name. */
 downloadUrl?: string
 url?: string
 notes?: string
 publishedAt?: string
 checkedAt?: number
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
  /** Compare the running build with the latest GitHub release or tag. */
  updateCheck?: (force?: boolean) => Promise<UpdateStatus>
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
    leefy?: Partial<DesktopBridge>
  }
}

export function isDesktop(): boolean {
  return Boolean(window.leefy && window.leefy.desktop)
}

export async function httpText(request: NetRequest): Promise<string> {
  const bridge = window.leefy && window.leefy.http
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
