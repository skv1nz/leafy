import type { Credentials } from '../state/store'
import type { Track } from '../data/types'
import { httpJson, httpText } from './net'
import { searchSources } from '../sources'
import { getSoundcloudClientId } from '../sources/soundcloud'

export type ImportPlatform = 'spotify' | 'yandex' | 'soundcloud'
export type ImportKind = 'playlist' | 'album' | 'track' | 'lines'

export type ImportedTrack = {
  title: string
  artist: string
  album?: string
  duration: number
  artworkUrl?: string
  sourceUrl?: string
}

export type ImportedCollection = {
  platform: ImportPlatform | 'lines'
  kind: ImportKind
  title: string
  url: string
  tracks: ImportedTrack[]
  note?: string
}

export type MatchProgress = (done: number, total: number, matched: number) => void
export type MatchResult = {
  matched: Array<{ imported: ImportedTrack; track: Track }>
  unmatched: ImportedTrack[]
}

export class ImportError extends Error {
  code: string
  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'ImportError'
    this.code = code
  }
}

const MAX_TRACKS = 300
const SPOTIFY = /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|track)\/([A-Za-z0-9]+))|(?:spotify:(playlist|album|track):([A-Za-z0-9]+))/i
const YANDEX_PLAYLIST = /music\.yandex\.[a-z]+\/users\/([^/?#]+)\/playlists\/([^/?#]+)/i
// The share button now produces a link without the owner: /playlists/<uuid>, optionally prefixed
// with the kind of playlist (lk. liked, ps. user, ch. chart). The old parser only knew the
// /users/<login>/playlists/<kind> form, which is why a valid share link was called a bad URL.
const YANDEX_UUID_PLAYLIST = /music\.yandex\.[a-z]+\/playlists\/((?:(?:lk|ps|pl|ch)\.)?[0-9a-fA-F-]{18,})/i
const YANDEX_ALBUM = /music\.yandex\.[a-z]+\/album\/(\d+)(?:\/track\/(\d+))?/i
const YANDEX_TRACK = /music\.yandex\.[a-z]+\/track\/(\d+)/i
const SOUNDCLOUD = /^https?:\/\/(?:www\.|m\.)?soundcloud\.com\//i

export function detectPlatform(value: string): ImportPlatform | null {
  const url = value.trim()
  if (SPOTIFY.test(url)) return 'spotify'
  if (YANDEX_PLAYLIST.test(url) || YANDEX_UUID_PLAYLIST.test(url) || YANDEX_ALBUM.test(url) || YANDEX_TRACK.test(url)) return 'yandex'
  if (SOUNDCLOUD.test(url)) return 'soundcloud'
  return null
}

function cleanText(value: unknown, max = 180): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function artistsOf(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => cleanText((item as { name?: string })?.name ?? item, 80)).filter(Boolean).join(', ')
  return cleanText(value, 160)
}

function spotifyTrack(item: any): ImportedTrack | null {
  const track = item?.track ?? item
  if (!track?.name) return null
  return {
    title: cleanText(track.name),
    artist: artistsOf(track.artists),
    album: cleanText(track.album?.name, 120) || undefined,
    duration: Math.max(0, Math.round(Number(track.duration_ms ?? 0) / 1000)),
    artworkUrl: track.album?.images?.[0]?.url || undefined,
    sourceUrl: track.external_urls?.spotify || undefined,
  }
}

async function spotifyApi(url: string, token: string): Promise<any> {
  return httpJson<any>({ url, headers: { Authorization: `Bearer ${token}` } })
}

async function spotifyFromApi(ref: { kind: string; id: string }, token: string): Promise<ImportedCollection> {
  const base = 'https://api.spotify.com/v1'
  if (ref.kind === 'track') {
    const track = await spotifyApi(`${base}/tracks/${ref.id}`, token)
    const mapped = spotifyTrack(track)
    if (!mapped) throw new ImportError('import.empty')
    return { platform: 'spotify', kind: 'track', title: mapped.title, url: `https://open.spotify.com/track/${ref.id}`, tracks: [mapped] }
  }
  const collection = await spotifyApi(`${base}/${ref.kind}s/${ref.id}`, token)
  let next: string | null = `${base}/${ref.kind}s/${ref.id}/tracks?limit=100&offset=0`
  const tracks: ImportedTrack[] = []
  while (next && tracks.length < MAX_TRACKS) {
    const page: any = await spotifyApi(next, token)
    for (const item of page.items ?? []) {
      const mapped = spotifyTrack(item)
      if (mapped) tracks.push(mapped)
    }
    next = page.next ?? null
  }
  if (!tracks.length) throw new ImportError('import.empty')
  return {
    platform: 'spotify',
    kind: ref.kind as 'playlist' | 'album',
    title: cleanText(collection.name) || (ref.kind === 'playlist' ? 'Spotify playlist' : 'Spotify album'),
    url: `https://open.spotify.com/${ref.kind}/${ref.id}`,
    tracks: tracks.slice(0, MAX_TRACKS),
  }
}

function deepFind(value: unknown, predicate: (item: any) => boolean, depth = 0): any {
  if (depth > 9 || !value || typeof value !== 'object') return null
  const item = value as any
  if (predicate(item)) return item
  for (const child of Object.values(item)) {
    const found = deepFind(child, predicate, depth + 1)
    if (found) return found
  }
  return null
}

async function spotifyFromEmbed(ref: { kind: string; id: string }): Promise<ImportedCollection> {
  const html = await httpText({ url: `https://open.spotify.com/embed/${ref.kind}/${ref.id}` })
  const raw = /<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1]
  if (!raw) throw new ImportError('import.spotifyKey')
  let data: any
  try { data = JSON.parse(raw) } catch { throw new ImportError('import.spotifyKey') }
  const entity = deepFind(data, (item) => Array.isArray(item.trackList) && item.trackList.length > 0)
    ?? deepFind(data, (item) => Array.isArray(item.tracks) && item.tracks.length > 0)
  const list = entity?.trackList ?? entity?.tracks
  if (!Array.isArray(list)) {
    // A single-track embed ships no track list: the entity itself carries title and artist.
    const single = deepFind(data, (item) => item?.type === 'track' && Boolean(item.title ?? item.name) && Array.isArray(item.artists))
    const title = cleanText(single?.title ?? single?.name)
    if (!single || !title) throw new ImportError('import.spotifyKey')
    const cover = single.visualIdentity?.image?.[0]?.url ?? single.coverArt?.sources?.[0]?.url
    return {
      platform: 'spotify',
      kind: 'track',
      title,
      url: `https://open.spotify.com/track/${ref.id}`,
      tracks: [{
        title,
        artist: artistsOf(single.artists),
        duration: Math.max(0, Math.round(Number(single.duration ?? 0) / 1000)),
        artworkUrl: typeof cover === 'string' ? cover : undefined,
        sourceUrl: `https://open.spotify.com/track/${ref.id}`,
      }],
      note: 'import.spotifyPublic',
    }
  }
  const tracks = list.map((item: any) => {
    const title = cleanText(item.title ?? item.name)
    const artist = artistsOf(item.subtitle ?? item.artists)
    if (!title) return null
    return {
      title,
      artist,
      album: cleanText(item.album?.name, 120) || undefined,
      duration: Math.max(0, Math.round(Number(item.duration ?? item.duration_ms ?? 0) / (item.duration > 10000 ? 1000 : 1))),
      artworkUrl: item.coverArt?.sources?.[0]?.url || item.album?.images?.[0]?.url || undefined,
      sourceUrl: item.uri?.startsWith('spotify:track:') ? `https://open.spotify.com/track/${item.uri.split(':').pop()}` : undefined,
    }
  }).filter(Boolean) as ImportedTrack[]
  if (!tracks.length) throw new ImportError('import.empty')
  return {
    platform: 'spotify',
    kind: ref.kind as 'playlist' | 'album' | 'track',
    title: cleanText(entity?.title ?? entity?.name) || 'Spotify',
    url: `https://open.spotify.com/${ref.kind}/${ref.id}`,
    tracks: tracks.slice(0, MAX_TRACKS),
    note: 'import.spotifyPublic',
  }
}

function yandexTrack(item: any): ImportedTrack | null {
  const track = item?.track ?? item
  if (!track?.title) return null
  const album = track.albums?.[0]
  return {
    title: cleanText(track.title),
    artist: artistsOf(track.artists),
    album: cleanText(album?.title, 120) || undefined,
    duration: Math.max(0, Math.round(Number(track.durationMs ?? 0) / 1000)),
    artworkUrl: album?.coverUri ? `https://${String(album.coverUri).replace('%%', '600x600')}` : undefined,
    sourceUrl: `https://music.yandex.ru/track/${track.id ?? ''}`,
  }
}

function httpStatus(error: unknown): number | null {
  const match = /HTTP (\d{3})/.exec(String((error as Error)?.message ?? ''))
  return match ? Number(match[1]) : null
}

async function yandexGet(path: string, token: string): Promise<any> {
  try {
    return await httpJson<any>({
      url: `https://api.music.yandex.net${path}`,
      headers: token ? { Authorization: `OAuth ${token}` } : {},
    })
  } catch (error) {
    const status = httpStatus(error)
    if (status === 401 || status === 403) throw new ImportError('import.yandexAuth')
    if (status === 451) throw new ImportError('import.yandexRegion')
    if (status === 404) throw new ImportError('import.yandexMissing')
    throw new ImportError('import.yandexUnavailable', String((error as Error)?.message ?? ''))
  }
}

/** A playlist object from any of the API shapes: {result:{playlist}}, {result:{playlists:[…]}}, {result}. */
function yandexPlaylist(data: any): any | null {
  const result = data?.result
  const playlist = result?.playlist ?? (Array.isArray(result?.playlists) ? result.playlists[0] : result)
  return playlist && Array.isArray(playlist.tracks) ? playlist : null
}

/**
 * Share links carry only the playlist uuid. The web player reads it through
 * GET /playlist/{uuid}; the response keeps the whole track list and the resume token, so nothing
 * changes for tracks that cannot be played without one.
 */
async function yandexPlaylistByUuid(uuid: string, token: string, url: string): Promise<ImportedCollection> {
  const data = await yandexGet(`/playlist/${encodeURIComponent(uuid)}?resumeStream=false&richTracks=false`, token)
  const result = yandexPlaylist(data)
  if (!result) throw new ImportError('import.empty')
  const tracks = (result.tracks ?? []).map(yandexTrack).filter(Boolean) as ImportedTrack[]
  if (!tracks.length) throw new ImportError('import.empty')
  const owner = cleanText(result.owner?.login, 80)
  return {
    platform: 'yandex',
    kind: 'playlist',
    title: cleanText(result.title) || (owner ? `Яндекс Музыка — ${owner}` : 'Яндекс Музыка'),
    url,
    tracks: tracks.slice(0, MAX_TRACKS),
  }
}

async function yandexCollection(url: string, token: string): Promise<ImportedCollection> {
  const uuidPlaylist = YANDEX_UUID_PLAYLIST.exec(url)
  if (uuidPlaylist) return yandexPlaylistByUuid(uuidPlaylist[1], token, url)
  const playlist = YANDEX_PLAYLIST.exec(url)
  if (playlist) {
    const data = await yandexGet(`/users/${encodeURIComponent(playlist[1])}/playlists/${encodeURIComponent(playlist[2])}`, token)
    const result = yandexPlaylist(data)
    const list = result?.tracks ?? []
    const tracks = list.map(yandexTrack).filter(Boolean) as ImportedTrack[]
    if (!tracks.length) throw new ImportError('import.empty')
    return { platform: 'yandex', kind: 'playlist', title: cleanText(result?.title) || 'Яндекс Музыка', url, tracks: tracks.slice(0, MAX_TRACKS) }
  }
  const album = YANDEX_ALBUM.exec(url)
  if (album) {
    if (album[2]) {
      const data = await yandexGet(`/tracks/${album[2]}`, token)
      const tracks = (data?.result ?? []).map(yandexTrack).filter(Boolean) as ImportedTrack[]
      if (!tracks.length) throw new ImportError('import.empty')
      return { platform: 'yandex', kind: 'track', title: tracks[0].title, url, tracks }
    }
    const data = await yandexGet(`/albums/${album[1]}/with-tracks`, token)
    const result = data?.result ?? {}
    const tracks = (result.volumes ?? []).flat().map(yandexTrack).filter(Boolean) as ImportedTrack[]
    if (!tracks.length) throw new ImportError('import.empty')
    return { platform: 'yandex', kind: 'album', title: cleanText(result.title) || 'Яндекс Музыка', url, tracks: tracks.slice(0, MAX_TRACKS) }
  }
  const track = YANDEX_TRACK.exec(url)
  if (track) {
    const data = await yandexGet(`/tracks/${track[1]}`, token)
    const tracks = (data?.result ?? []).map(yandexTrack).filter(Boolean) as ImportedTrack[]
    if (!tracks.length) throw new ImportError('import.empty')
    return { platform: 'yandex', kind: 'track', title: tracks[0].title, url, tracks }
  }
  throw new ImportError('import.badUrl')
}

function soundcloudTrack(item: any): ImportedTrack | null {
  if (!item?.title) return null
  const artwork = typeof item.artwork_url === 'string' ? item.artwork_url.replace('-large', '-t500x500') : undefined
  return {
    title: cleanText(item.title),
    artist: cleanText(item.publisher_metadata?.artist ?? item.user?.username, 160),
    album: cleanText(item.playlist?.title, 120) || undefined,
    duration: Math.max(0, Math.round(Number(item.duration ?? 0) / 1000)),
    artworkUrl: artwork,
    sourceUrl: item.permalink_url,
  }
}

// The resolve endpoint returns full objects only for the first few tracks of a set; the rest
// arrive as {id, kind} stubs, which used to be dropped as untitled. Fetch those ids in batches
// so a 300-track set imports as a set and not as its first five songs.
async function soundcloudHydrate(tracks: any[], clientId: string): Promise<any[]> {
  const missing = tracks.filter((item) => item && item.id && !item.title).map((item) => item.id)
  if (!missing.length) return tracks
  const byId = new Map<number, any>()
  for (let start = 0; start < missing.length; start += 50) {
    const chunk = missing.slice(start, start + 50)
    try {
      const data = await httpJson<any>({ url: `https://api-v2.soundcloud.com/tracks?ids=${chunk.join(',')}&client_id=${encodeURIComponent(clientId)}` })
      const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.collection) ? data.collection : []
      for (const item of list) if (item?.id && item?.title) byId.set(Number(item.id), item)
    } catch { /* a missing batch costs some tracks, not the whole transfer */ }
  }
  return tracks.map((item) => (item && !item.title && byId.has(Number(item.id)) ? byId.get(Number(item.id)) : item))
}

async function soundcloudCollection(url: string, credentials: Credentials): Promise<ImportedCollection> {
  const clientId = credentials.soundcloud.trim() || await getSoundcloudClientId()
  if (!clientId) throw new ImportError('import.soundcloudKey')
  let data: any
  try {
    data = await httpJson<any>({ url: `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(url)}&client_id=${encodeURIComponent(clientId)}` })
  } catch (error) {
    const status = httpStatus(error)
    if (status === 401 || status === 403) throw new ImportError('import.soundcloudAuth')
    if (status === 404) throw new ImportError('import.soundcloudMissing')
    throw new ImportError('import.soundcloudKey', String((error as Error)?.message ?? ''))
  }
  const raw = data?.kind === 'playlist' ? (data.tracks ?? []).slice(0, MAX_TRACKS) : [data]
  const list = data?.kind === 'playlist' ? await soundcloudHydrate(raw, clientId) : raw
  const tracks = list.map((item: any) => soundcloudTrack(item)).filter(Boolean) as ImportedTrack[]
  if (!tracks.length) throw new ImportError('import.empty')
  return {
    platform: 'soundcloud',
    kind: data?.kind === 'playlist' ? 'playlist' : 'track',
    title: cleanText(data?.title) || 'SoundCloud',
    url,
    tracks: tracks.slice(0, MAX_TRACKS),
    note: data?.kind === 'playlist' && Number(data?.track_count ?? 0) > raw.length ? 'import.soundcloudPartial' : undefined,
  }
}

export async function importFromUrl(url: string, credentials: Credentials): Promise<ImportedCollection> {
  const clean = url.trim()
  const platform = detectPlatform(clean)
  if (!platform) throw new ImportError('import.badUrl')
  if (platform === 'soundcloud') return soundcloudCollection(clean, credentials)
  if (platform === 'yandex') return yandexCollection(clean, credentials.yandex)
  const match = SPOTIFY.exec(clean)
  const kind = (match?.[1] ?? match?.[3] ?? 'playlist').toLowerCase()
  const id = match?.[2] ?? match?.[4] ?? ''
  if (!id) throw new ImportError('import.badUrl')
  const ref = { kind, id }
  if (credentials.spotify.trim()) {
    try {
      return await spotifyFromApi(ref, credentials.spotify.trim())
    } catch (error) {
      // An expired token must not hide a public playlist: the embed page still carries its tracks.
      try { return await spotifyFromEmbed(ref) } catch { throw error }
    }
  }
  return spotifyFromEmbed(ref)
}

export function parseLines(text: string): ImportedTrack[] {
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, MAX_TRACKS)
  return rows.map((row) => {
    const cells = row.split(/\t|\s+[-–—]\s+|\s*\|\s*/).map((cell) => cell.trim()).filter(Boolean)
    if (cells.length >= 2) return { title: cleanText(cells[1]), artist: cleanText(cells[0]), duration: 0 }
    return { title: cleanText(row), artist: '', duration: 0 }
  }).filter((item) => item.title.length > 0)
}

function norm(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\((?:feat|ft|with|prod|remaster)[^)]*\)/gi, ' ')
    .replace(/\b(?:official|audio|video|lyrics?|remaster(?:ed)?|radio edit)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function scoreMatch(imported: ImportedTrack, track: Track): number {
  const target = norm(imported.title)
  const found = norm(track.title)
  if (!target || !found) return 0
  let score = 0
  if (target === found) score += 70
  else if (found.includes(target) || target.includes(found)) score += 44
  else {
    const targetWords = new Set(target.split(' ').filter((word) => word.length > 2))
    const foundWords = new Set(found.split(' ').filter((word) => word.length > 2))
    if (!targetWords.size || !foundWords.size) return 0
    let overlap = 0
    for (const word of targetWords) if (foundWords.has(word)) overlap += 1
    score += Math.round((overlap / Math.max(targetWords.size, foundWords.size)) * 36)
  }
  const importedArtist = norm(imported.artist)
  const foundArtist = norm(track.artist)
  if (importedArtist && foundArtist) {
    if (importedArtist === foundArtist) score += 24
    else if (foundArtist.includes(importedArtist) || importedArtist.includes(foundArtist)) score += 16
    else if (importedArtist.split(' ').some((part) => part.length > 2 && foundArtist.includes(part))) score += 7
  }
  if (imported.duration > 0 && track.duration > 0) {
    const diff = Math.abs(imported.duration - track.duration)
    if (diff <= 4) score += 24
    else if (diff <= 12) score += 12
    else if (diff > 60) score -= 24
  }
  return score
}

export async function matchImportedTracks(
  items: ImportedTrack[],
  credentials: Credentials,
  onProgress?: MatchProgress,
): Promise<MatchResult> {
  const matched: Array<{ imported: ImportedTrack; track: Track }> = []
  const unmatched: ImportedTrack[] = []
  let next = 0
  let done = 0
  const workers = Math.min(3, items.length)
  const run = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      const imported = items[index]
      let best: Track | undefined
      let bestScore = 0
      try {
        const result = await searchSources(`${imported.title} ${imported.artist}`.trim(), credentials, ['soundcloud', 'youtube'])
        for (const track of result.tracks) {
          const score = scoreMatch(imported, track)
          if (score > bestScore) { best = track; bestScore = score }
        }
      } catch { /* one missing match is not a failed transfer */ }
      if (best && bestScore >= 42) matched[index] = { imported, track: best }
      else unmatched[index] = imported
      done += 1
      onProgress?.(done, items.length, matched.filter(Boolean).length)
    }
  }
  if (workers > 0) await Promise.all(Array.from({ length: workers }, () => run()))
  return { matched: matched.filter(Boolean), unmatched: unmatched.filter(Boolean) }
}
