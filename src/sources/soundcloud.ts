import type { Track } from '../data/types'
import { httpJson } from '../lib/net'
import { mapItunesGenre } from './itunes'
import { normalizeTitle, searchTerm } from '../data/artistCatalog'
import type { SourceAdapter } from './types'

const PAGE_SIZE = 20

// An uploader labels a teaser in the title, and that label is the only thing that keeps a
// thirty-second cut of a full song out of the results. A title that is only a snippet word is
// left alone: the uploader may well have named their track that way.
// \b does not work for Cyrillic: JavaScript counts only Latin letters as word characters, so
// "сниппет" never had a boundary and Russian teasers slipped through. The lookarounds below
// treat any letter or digit in any script as a word character.
const SNIPPET_WORD = /(?<![\p{L}\p{N}])(?:снипп?ет|снипет|snippet|teaser|тизер|отрывок|фрагмент|preview\s*cut)(?![\p{L}\p{N}])/iu
// "(сниппет)", "[snippet]", "(snippet by skrill)", "(снипет ver.)": a label that wraps the cut.
const SNIPPET_TAG = /[[(]\s*(?:snippet|teaser|снипп?ет|снипет)[^)\]]{0,24}[)\]]/iu
const SNIPPET_QUERY = /^(?:\s*(?:snippet|teaser|снипп?ет|снипет)\s*)$/iu

/** Whether a SoundCloud row is a teaser of a song rather than the song itself. */
export function isSnippetRow(title: string): boolean {
  if (!title || SNIPPET_QUERY.test(title)) return false
  return SNIPPET_WORD.test(title) || SNIPPET_TAG.test(title)
}

// The desktop shell can obtain SoundCloud's public web client id, so a personal app key is
// optional. The id rotates; the shell caches it and this module asks for a fresh one on failure.
let publicClientId = ''

export async function getSoundcloudClientId(force = false): Promise<string | undefined> {
 if (!force && publicClientId) return publicClientId
 try {
 const result = await window.leafy?.soundcloudClientId?.(force) as { ok?: boolean; clientId?: string } | undefined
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

/** A transcoding URL carries its own expiry, so a stream kept past it only ever answers 403. */
function expiresAt(url: string): number | null {
  try {
    const stamp = Number(new URL(url).searchParams.get('expires'))
    return stamp > 0 ? stamp : null
  } catch {
    return null
  }
}

export async function resolveSoundcloudStream(trackId: string, clientId: string, options: { refresh?: boolean } = {}): Promise<SoundcloudStream | undefined> {
  const cacheKey = `${clientId}:${trackId}`
  const cached = streamCache.get(cacheKey)
  // A prefetch keeps the entry hot for hls.js; a playback request asks for a live URL again
  // instead of handing the CDN a signature that has already run out. The signature expiry is
  // what bounds the entry, not a fixed TTL: a URL kept past its own "expires" answers 403, and
  // that used to surface as a track that simply would not load.
  if (cached && !options.refresh) {
    const expiry = expiresAt(cached.value.url)
    const live = expiry ? expiry * 1000 - 30_000 : cached.at + STREAM_TTL
    if (Date.now() < Math.min(cached.at + STREAM_TTL, live)) return cached.value
    streamCache.delete(cacheKey)
  }
  const running = options.refresh ? undefined : streamInflight.get(cacheKey)
  if (running) return running
  const task = (async () => {
    // Picking a preset needs the track page; any granted one names the same media objects.
    const payload = await httpJson<{ media?: { transcodings?: SoundcloudTranscoding[] }; policy?: string }>({
      url: `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(trackId)}?client_id=${encodeURIComponent(clientId)}`,
    })
    const list = payload.media?.transcodings ?? []
    // SoundCloud increasingly serves newer uploads only as SAMPLE-AES (FairPlay) HLS. hls.js has
    // no key-delivery path for those, so play() stayed pending until the engine gave up and the
    // listener saw a dead row. A progressive stream wins; a plain (unencrypted) HLS stream is the
    // next best thing. Encrypted transcodings are skipped so the caller can try another upload,
    // YouTube or a preview instead of waiting out the timeout.
    // A protocol of "ctr-encrypted-hls" (and the older "cbcs-encrypted-hls") is FairPlay/DASH
    // protected: hls.js has no key delivery for it, so such a link only ever hangs the player.
    const plain = list.filter((item) => item.url && !/encrypted/i.test(String(item.format?.protocol || '')))
    const ordered = [
      ...plain.filter((item) => item.format?.protocol === 'progressive'),
      ...plain.filter((item) => item.format?.protocol === 'hls'),
      // Unknown-but-unencrypted protocols are still worth one try before giving up on the row.
      ...plain.filter((item) => !/^(progressive|hls)$/i.test(String(item.format?.protocol || ''))),
    ]
    let lastError: unknown = null
    for (const transcoding of ordered) {
      try {
        const stream = await httpJson<{ url?: string }>({
          url: `${transcoding.url}${transcoding.url?.includes('?') ? '&' : '?'}client_id=${encodeURIComponent(clientId)}`,
        })
        if (!stream.url) continue
        const value = { url: stream.url, hls: /m3u8/i.test(stream.url) || transcoding.format?.protocol === 'hls' }
        streamCache.set(cacheKey, { value, at: Date.now() })
        return value
      } catch (error) {
        // One preset can be refused while the next one plays; a dead first link is not the answer.
        lastError = error
      }
    }
    if (lastError) throw lastError
    return undefined
  })().finally(() => { streamInflight.delete(cacheKey) })
  streamInflight.set(cacheKey, task)
  return task
}

const FULL_CACHE = new Map<string, Promise<number | null>>()

type SoundcloudSearchHit = SoundcloudTrack & { policy?: string; streamable?: boolean }

/** Two names that mean the same act: "Gone.Fludd", "GONE.FLUDD", "Gone Fludd Music". */
function sameAct(left: string, right: string): boolean {
  if (!left || !right) return false
  return left === right || left.includes(right) || right.includes(left)
}

function pageKey(item: SoundcloudTrack): string {
  return normalizeTitle(item.user?.username ?? '')
}

/** The artist the uploader typed into their own metadata. */
function creditKey(item: SoundcloudTrack): string {
  return normalizeTitle(item.publisher_metadata?.artist ?? '')
}

/** The "Artist - Title" prefix, which is what a re-upload usually copies from the original. */
function titleCreditKey(item: SoundcloudTrack): string {
  const prefix = String(item.title || '').match(/^(.{2,60}?)\s+[-–—]\s+(.{2,})$/u)
  return prefix ? normalizeTitle(prefix[1]) : ''
}

/**
 * Whether a row names an artist that its own page does not back up. SoundCloud fills publisher
 * metadata from whatever the uploader typed, so a re-upload page can claim "GONE.Fludd" as the
 * artist while the page itself is called "narkofugly" — that is exactly the fake artist the source
 * link used to open. A page may only speak for an artist it is named after; verified channels and
 * honest credits ("GONE.Fludd, qvax") are left alone.
 */
function honestUpload(item: SoundcloudTrack): boolean {
  const page = pageKey(item)
  if (!page) return false
  const credit = creditKey(item)
  const prefix = titleCreditKey(item)
  // A title that credits somebody the page is not and the metadata does not mention is a re-upload:
  // "GONE.Fludd - Код Гиас (full)" on a page called "coldcoreagain" is not GONE.Fludd's upload.
  if (prefix && !sameAct(prefix, page) && !sameAct(prefix, credit) && !item.user?.verified) return false
  if (credit && !sameAct(page, credit) && !sameAct(prefix, credit)) return false
  return true
}

/** Whether a SoundCloud page name belongs to the given artist ("GONE.FLUDD" vs "Gone.Fludd"). */
export function isArtistPage(pageName: string, artist: string): boolean {
  return sameAct(normalizeTitle(pageName), normalizeTitle(artist))
}

// A stored row can point at a page that only re-uploaded the song, and that page both plays the
// wrong file and opens the wrong artist. The upload's own page name decides, so it is kept for the
// session: one request per track, shared with the stream resolution below.
const uploaderCache = new Map<string, { page: string; verified: boolean; at: number }>()
const UPLOADER_TTL = 25 * 60 * 1000

export async function soundcloudUploader(trackId: string, clientId: string): Promise<{ page: string; verified: boolean } | undefined> {
  const cached = uploaderCache.get(trackId)
  if (cached && Date.now() - cached.at < UPLOADER_TTL) return cached
  const payload = await httpJson<{ user?: { username?: string; verified?: boolean } }>({
    url: `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(trackId)}?client_id=${encodeURIComponent(clientId)}`,
  })
  const page = payload.user?.username?.trim() || ''
  if (!page) return undefined
  const value = { page, verified: Boolean(payload.user?.verified), at: Date.now() }
  uploaderCache.set(trackId, value)
  return value
}

/**
 * Whether the upload comes from the artist's own page. Only a page named after the artist, a
 * verified page of that artist, or a page whose name is the credited act counts: a stranger's page
 * that merely mentions the artist in its metadata never does, because that is how re-uploads posed
 * as official artists.
 */
function officialUpload(item: SoundcloudTrack, artistKey: string): boolean {
  const page = pageKey(item)
  if (!page) return false
  if (page === artistKey) return true
  if (item.user?.verified && sameAct(page, artistKey)) return true
  const credit = creditKey(item)
  return Boolean(credit) && sameAct(credit, artistKey) && sameAct(credit, page)
}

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
 // Never accept a stranger's upload just because the titles match: the hit must come from the
 // artist's own page, name them in publisher metadata, or be a verified page of that artist.
 // A row that only mentions the artist in its title is exactly the fake re-upload this guards on.
 const ours = (item: SoundcloudSearchHit) => honestUpload(item) && officialUpload(item, artistKey)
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
  // "Title (сниппет)" is a teaser of a song, not the song. Search used to mix them into the real
  // results, and a teaser that stops at thirty seconds reads as a broken track.
  if (isSnippetRow(item.title)) return false
  // An unlabelled cut is caught by its length: a full song is never half a minute.
  return !item.duration || item.duration > 35000
}

/**
 * One page of results often carries the same recording several times: the official upload, a fan
 * re-upload and a page that squatted the artist name. When two rows are the same title by the same
 * credited artist and the same length, only the one with real metadata survives.
 */
function officialRows(items: SoundcloudTrack[]): SoundcloudTrack[] {
  const rank = (item: SoundcloudTrack) =>
    (item.publisher_metadata?.artist ? 8 : 0) + (item.user?.verified ? 4 : 0) + (item.policy === 'ALLOW' && item.streamable ? 1 : 0)
  const bySong = new Map<string, SoundcloudTrack>()
  for (const item of items) {
    // Only the song and its length identify a recording here. The page name used to be part of the
    // key, so the artist's own upload and a fan re-upload of the same song both survived, and the
    // duplicate pointed the listener at a stranger's page.
    const key = `${normalizeTitle(item.title)}|${Math.round(item.duration / 1000)}`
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
 // "Artist - Title" is the usual SoundCloud upload name, and the artist may be named twice: in
 // front of the title and by the credit. The prefix goes away only when it names that same
 // artist, so the song is filed under its real artist instead of a re-upload's page name.
 // A row with no credit keeps its prefix: there the title is the only place the artist appears,
 // and it is also what keeps an uploader who squatted a name from looking like the label.
 const prefix = title.match(/^(.{2,60}?)\s+[-–—]\s+(.{2,})$/u)
 if (prefix) {
 const left = prefix[1].trim()
 const right = prefix[2].trim()
 const head = left.toLowerCase()
 // "GONE.Fludd", "GONE.Fludd prod. X": the left side only has to start with the credited name.
 const names = credit ? normalizeTitle(left) === normalizeTitle(credit) || head.startsWith(credit.toLowerCase()) : false
 if (names && normalizeTitle(right) !== normalizeTitle(artist)) title = right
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
  // Re-uploads of somebody else's song are not results: the listener asked for the artist, not for
  // a page that reposted them. Rows from the artist's own page and label uploads stay untouched.
  const items = officialRows(raw.filter((item) => playableRow(item) && honestUpload(item)))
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
