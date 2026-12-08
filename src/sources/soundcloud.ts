import type { Track } from '../data/types'
import { httpJson } from '../lib/net'
import { mapItunesGenre } from './itunes'
import { normalizeTitle, searchTerm } from '../data/artistCatalog'
import type { SourceAdapter } from './types'

const PAGE_SIZE = 20

// The desktop shell can obtain SoundCloud's public web client id, so a personal app key is
// optional. The id rotates; the shell caches it and this module asks for a fresh one on failure.
let publicClientId = ''

export async function getSoundcloudClientId(force = false): Promise<string | undefined> {
 if (!force && publicClientId) return publicClientId
 try {
 const result = await window.leefy?.soundcloudClientId?.(force) as { ok?: boolean; clientId?: string } | undefined
 if (result?.ok && result.clientId) {
 publicClientId = result.clientId
 return publicClientId
 }
 } catch { /* browser build or a refused request */ }
 return undefined
}

async function clientFor(credentials: { soundcloud: string }, force = false): Promise<string | undefined> {
 return credentials.soundcloud.trim() || getSoundcloudClientId(force)
}

async function searchPage(query: string, credentials: { soundcloud: string }, offset: number): Promise<{ tracks: Track[]; hasMore: boolean }> {
 const clientId = await clientFor(credentials)
 if (!clientId) throw new Error('SoundCloud client id is unavailable')
 try {
 return await fetchPage(query, clientId, offset)
 } catch (error) {
 // The public id may have been rotated. A key supplied by the user is theirs to fix.
 if (credentials.soundcloud.trim()) throw error
 const fresh = await getSoundcloudClientId(true)
 if (!fresh || fresh === clientId) throw error
 return fetchPage(query, fresh, offset)
 }
}

type SoundcloudTrack = {
  id: number
  title: string
  user?: { username?: string; verified?: boolean }
  genre?: string
  duration: number
  artwork_url?: string
  permalink_url: string
  playback_count?: number
  created_at?: string
 publisher_metadata?: { artist?: string; isrc?: string }
 /** "ALLOW" for a public upload; "BLOCK" rows refuse every stream request. */
 policy?: string
 streamable?: boolean
 /** "playable" | "preview" | "blocked" on newer API responses. */
 access?: string
 /** "SUB_HIGH_TIER" is a Go+ exclusive, which never streams for an anonymous listener. */
 monetization_model?: string
}

type SoundcloudTranscoding = { url?: string; format?: { protocol?: string; mime_type?: string } }

export type SoundcloudStream = { url: string; hls: boolean }

// Two API round-trips per play add up on replays and on skips back: a resolved stream stays valid
// for a while, so keep it and share one request between concurrent callers.
const STREAM_TTL = 25 * 60 * 1000
const streamCache = new Map<string, { value: SoundcloudStream; at: number }>()
const streamInflight = new Map<string, Promise<SoundcloudStream | undefined>>()

export async function resolveSoundcloudStream(trackId: string, clientId: string): Promise<SoundcloudStream | undefined> {
  const cached = streamCache.get(`${clientId}:${trackId}`)
  if (cached && Date.now() - cached.at < STREAM_TTL) return cached.value
  const running = streamInflight.get(`${clientId}:${trackId}`)
  if (running) return running
  const task = (async () => {
    const payload = await httpJson<{ media?: { transcodings?: SoundcloudTranscoding[] } }>({
      url: `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(trackId)}?client_id=${encodeURIComponent(clientId)}`,
    })
    const list = payload.media?.transcodings ?? []
    // SoundCloud increasingly serves newer uploads only as SAMPLE-AES (FairPlay) HLS. hls.js has
    // no key-delivery path for those, so play() stayed pending until the engine gave up and the
    // listener saw a dead row. A progressive stream wins; a plain (unencrypted) HLS stream is the
    // next best thing. Encrypted transcodings are skipped so the caller can try another upload,
    // YouTube or a preview instead of waiting out the timeout.
    const transcoding = list.find((item) => item.format?.protocol === 'progressive')
      ?? list.find((item) => item.format?.protocol === 'hls')
    if (!transcoding?.url) return undefined
    const stream = await httpJson<{ url?: string }>({
      url: `${transcoding.url}${transcoding.url.includes('?') ? '&' : '?'}client_id=${encodeURIComponent(clientId)}`,
    })
    if (!stream.url) return undefined
    const value = { url: stream.url, hls: /m3u8/i.test(stream.url) || transcoding.format?.protocol === 'hls' }
    streamCache.set(`${clientId}:${trackId}`, { value, at: Date.now() })
    return value
  })().finally(() => { streamInflight.delete(`${clientId}:${trackId}`) })
  streamInflight.set(`${clientId}:${trackId}`, task)
  return task
}

const FULL_CACHE = new Map<string, Promise<number | null>>()

type SoundcloudSearchHit = SoundcloudTrack & { policy?: string; streamable?: boolean }

/**
 * Previews stop at 30 s and video rows should not need their video: ask SoundCloud for the real
 * upload by title. A full-length target must also match the recording length; a preview does not.
 */
export function findSoundcloudFullTrack(title: string, artist: string, clientId: string, duration = 0, allowRefresh = true): Promise<number | null> {
 const key = clientId + '|' + normalizeTitle(title) + '|' + artist.trim().toLowerCase() + '|' + (duration > 60 ? Math.round(duration) : 'preview')
 const hit = FULL_CACHE.get(key)
 if (hit) return hit
 const target = normalizeTitle(title)
 const artistKey = normalizeTitle(artist)
 const near = (item: SoundcloudSearchHit) => duration <= 60 || !item.duration || Math.abs(item.duration / 1000 - duration) <= Math.max(12, duration * 0.12)
 // Never accept a stranger's upload just because the titles match: the hit must belong to the
 // artist, name them in the title, or carry the same artist in publisher metadata.
 const ours = (item: SoundcloudSearchHit) => normalizeTitle(item.user?.username ?? '') === artistKey
 || normalizeTitle(item.title).includes(artistKey)
 || normalizeTitle(item.publisher_metadata?.artist ?? '').includes(artistKey)
 const searchOnce = async (cid: string, query: string): Promise<number | null> => {
 const url = new URL('https://api-v2.soundcloud.com/search/tracks')
 url.searchParams.set('q', query)
 url.searchParams.set('client_id', cid)
 url.searchParams.set('limit', '20')
 const found = await httpJson<{ collection?: SoundcloudSearchHit[] }>({ url: url.toString() })
 const list = officialRows((found.collection ?? []).filter((item) => playableRow(item) && near(item) && ours(item)))
 // The official upload wins when several rows match: the row with publisher metadata is the one
 // the label posted, and it is the only one that streams at full length.
 list.sort((a, b) => Number(Boolean(b.publisher_metadata?.artist)) - Number(Boolean(a.publisher_metadata?.artist)))
 const match = list.find((item) => normalizeTitle(item.title) === target)
 ?? list.find((item) => target.length > 3 && normalizeTitle(item.title).includes(target))
 return match ? match.id : null
 }
 const lookup = async (cid: string): Promise<number | null> => {
 // The artist-qualified query is precise. A title-only pass is the safety net for uploads whose
 // page name differs from the credit, which is common for official label channels.
 const exact = await searchOnce(cid, searchTerm(artist) + ' ' + title)
 if (exact !== null) return exact
 return searchOnce(cid, title)
 }
 const task = (async () => {
 const first = await lookup(clientId)
 if (first !== null) return first
 if (!allowRefresh) return null
 // A stale public id answers with 401; retry the same search once with a freshly scraped id.
 const fresh = await getSoundcloudClientId(true)
 if (!fresh || fresh === clientId) return null
 return await lookup(fresh)
 })().then((value) => {
 // A failed lookup used to stay cached as null for the whole session, so the track could never
 // recover without a reload.
 if (value === null) FULL_CACHE.delete(key)
 return value
 }).catch(() => {
 FULL_CACHE.delete(key)
 return null
 })
 FULL_CACHE.set(key, task)
 return task
}

const CREDIT_SPLIT = /\s*(?:,|&|\+|\s+и\s+|\s+x\s+)\s*/i

/**
 * Whether a search row can play for an anonymous listener at all. SoundCloud keeps indexed pages
 * for takedowns, blocked uploads and Go+ exclusives; those rows used to reach the player, where
 * every attempt died on a refused stream and the song looked broken instead of unavailable.
 */
function playableRow(item: SoundcloudTrack): boolean {
  if (!item.id || !item.title) return false
  if (item.policy === 'BLOCK' || item.streamable === false) return false
  if (item.access && item.access !== 'playable') return false
  if (item.monetization_model === 'SUB_HIGH_TIER') return false
  return !item.duration || item.duration > 30000
}

/**
 * One page of results often carries the same recording several times: the official upload, a fan
 * re-upload and a page that squatted the artist name. When two rows are the same title by the same
 * credited artist and the same length, only the one with real metadata survives.
 */
function officialRows(items: SoundcloudTrack[]): SoundcloudTrack[] {
  const rank = (item: SoundcloudTrack) =>
    (item.publisher_metadata?.artist ? 4 : 0) + (item.user?.verified ? 2 : 0) + (item.policy === 'ALLOW' && item.streamable ? 1 : 0)
  const bySong = new Map<string, SoundcloudTrack>()
  for (const item of items) {
    const credit = item.publisher_metadata?.artist || item.user?.username || ''
    const key = `${normalizeTitle(item.title)}|${normalizeTitle(credit)}|${Math.round(item.duration / 1000)}`
    const best = bySong.get(key)
    if (!best || rank(item) > rank(best)) bySong.set(key, item)
  }
  return [...bySong.values()]
}

function toTrack(item: SoundcloudTrack): Track {
 const genre = mapItunesGenre(item.genre)
 // The credit SoundCloud stores for a licensed upload is authoritative; the page name is only
 // whoever posted the file. A title prefix is never promoted into the artist: that is exactly how
 // fan re-uploads and name squatters ended up in the library next to the real artist.
 const credit = item.publisher_metadata?.artist?.trim()
 const uploader = item.user?.username?.trim() || 'SoundCloud artist'
 const artist = credit || uploader
 const guest = credit?.split(/\s*(?:,|&|\+|\s+и\s+|\s+x\s+)\s*/i).map((name) => name.trim()).filter(Boolean)[0]
 const mainArtist = credit ? guest || credit : uploader
 let title = item.title.trim()
 // "Artist - Title" is the usual SoundCloud upload name. Drop the prefix only when it repeats the
 // artist the metadata already credits; otherwise that left side is part of the title.
 const prefix = title.match(/^(.{2,60}?)\s+[-–—]\s+(.{2,})$/u)
 if (prefix) {
 const left = prefix[1].trim()
 if (normalizeTitle(left) === normalizeTitle(artist) && normalizeTitle(prefix[2]) !== normalizeTitle(artist)) title = prefix[2].trim()
 }
 return {
 id: `sc-${item.id}`,
 title,
 artist,
 mainArtist,
    album: 'SoundCloud',
    genre,
    tags: ['soundcloud', ...(item.genre ? [item.genre.toLowerCase()] : [])],
    descriptors: item.genre ? [item.genre] : [],
    source: 'soundcloud',
    seed: `sc-${item.id}`,
    duration: Math.round(item.duration / 1000),
    year: item.created_at ? Number(item.created_at.slice(0, 4)) : 2024,
    bpm: 96,
    streams: {},
    monthlyListeners: item.playback_count ?? 0,
    artworkUrl: item.artwork_url?.replace('-large', '-t500x500'),
    externalUrl: item.permalink_url,
  }
}

async function fetchPage(query: string, clientId: string, offset: number): Promise<{ tracks: Track[]; hasMore: boolean }> {
  const url = new URL('https://api-v2.soundcloud.com/search/tracks')
  url.searchParams.set('q', query)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('limit', String(PAGE_SIZE))
  url.searchParams.set('offset', String(offset))
  const payload = await httpJson<{ collection?: SoundcloudTrack[] }>({ url: url.toString() })
  const raw = payload.collection ?? []
  const items = officialRows(raw.filter(playableRow))
  return { tracks: items.map(toTrack), hasMore: raw.length >= PAGE_SIZE }
}

export const soundcloudSource: SourceAdapter = {
  id: 'soundcloud',
  label: 'SoundCloud',
  color: '#ff7043',
  needsKey: false,
  hint: { ru: 'Работает автоматически; свой client_id необязателен', en: 'Works automatically; your client_id is optional' },
  async search(query, credentials) {
    // A personal key is optional: searchPage resolves the public one.
    return (await searchPage(query, credentials, 0)).tracks
  },
  async more(query, credentials, cursor) {
    // A personal key is optional: searchPage resolves the public one.
    const offset = cursor === 'next' ? PAGE_SIZE : Number(cursor) || 0
    const page = await searchPage(query, credentials, offset)
    return { tracks: page.tracks, next: page.hasMore ? offset + PAGE_SIZE : null }
  },
}
