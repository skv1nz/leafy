export function mediaProxyUrl(remoteUrl?: string): string | undefined {
  if (!remoteUrl) return undefined
  // A browser/phone build is served by the little helper server, whose proxy is same-origin:
  // no second port, no CORS preflight for audio.
  const base = window.leefy?.mediaProxyBase
  if (base) return `${base}?u=${encodeURIComponent(remoteUrl)}`
  const port = window.leefy?.mediaPort
  if (!port) return remoteUrl
  if (/^http:\/\/127\.0\.0\.1:\d+\/proxy/.test(remoteUrl)) return remoteUrl
  return `http://127.0.0.1:${port}/proxy?u=${encodeURIComponent(remoteUrl)}`
}

export function isHlsUrl(url?: string): boolean {
  if (!url) return false
  return /\.m3u8/i.test(url)
}

/**
 * Ask the proxy for a playlist before the player does. The first hit on a SoundCloud CDN edge can
 * take seconds; hover already resolved the stream, so the request is free and the player then gets
 * the body from the proxy's in-memory cache instead of waiting on a cold edge.
 */
export function prefetchMedia(url?: string): void {
 if (!url || !isHlsUrl(url)) return
 const proxied = mediaProxyUrl(url)
 if (!proxied) return
 void fetch(proxied).then((response) => response.text()).catch(() => undefined)
}
