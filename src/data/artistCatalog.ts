import type { SourceId, Track } from './types'
import { httpJson } from '../lib/net'
import { mapItunesGenre } from '../sources/itunes'

/** Credentials shape kept local so the data layer never imports the React store at runtime. */
export type SourceCredentials = { spotify?: string; soundcloud?: string; yandex?: string }

export type ArtistCatalog = {
  key: string
  name: string
  avatar?: string
  tracks: Track[]
  sources: SourceId[]
  failed: SourceId[]
  fetchedAt: number
  /** Only what a platform actually publishes: followers, and monthly listeners when it says so. */
  followers?: number
  listeners?: number
  /** The same figures per platform, so a page can say where each number came from. */
  stats: ArtistStat[]
}

export type ArtistStat = { source: SourceId; followers?: number; listeners?: number }

type CatalogPull = { tracks: Track[]; avatar?: string; source: SourceId; followers?: number; listeners?: number }

const CACHE_KEY = 'leefy.artistcatalog.v12'
const CACHE_TTL = 6 * 60 * 60 * 1000
const CACHE_LIMIT = 8
const SOURCE_TIMEOUT = 7000

export function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** "Song (feat. X) [Remastered]" and "Song - Live" collapse to one key, so platforms merge. */
export function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s+-\s+.*$/, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function compact(value: string): string {
 return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

export function matchKey(value: string): string {
  return normalizeTitle(value)
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

const PLACEHOLDER_ALBUM = new Set(['soundcloud', 'single', 'singles', 'spotify', 'youtube', 'yandexmusic', 'яндексмузыка', 'unknown'])

/** The platform named a release, rather than echoing the track title or a "Single" placeholder. */
export function realAlbumName(track: Pick<Track, 'album' | 'title'>): string {
  const album = (track.album ?? '').trim()
  const normal = normalizeTitle(album)
  if (!normal || PLACEHOLDER_ALBUM.has(normal)) return ''
  if (normal === normalizeTitle(track.title)) return ''
  return album
}

/** The same image at a different size is the same cover: strip the platform suffix before comparing. */
export function coverKey(url: string | undefined): string {
  if (!url) return ''
  return url
    .split('?')[0]
    .replace(/\/\d+x\d+(?:bb|w|h)?\.(?:jpg|jpeg|png|webp)$/i, '')
    .replace(/-(?:t\d+x\d+|large|small|mini|original|crop|badge|big)(?:@\d+x)?\.(?:jpg|jpeg|png|webp)$/i, '')
}

/** "Мало 2.0" and "Malo 2.0" are one song; platforms just spell it in two alphabets. */
export function latinKey(value: string): string {
  return normalizeTitle(value).replace(/[а-яё]/g, (char) => TRANSLIT[char] ?? char)
}

/** Same song twice in one catalogue: the same title and a length close enough to be the same take. */
function sameRecording(a: Track, b: Track): boolean {
  if (a.duration <= 0 || b.duration <= 0) return true
  const longest = Math.max(a.duration, b.duration)
  // Buckets broke exactly on the boundary (89 s vs 90 s, 129 s vs 130 s) and left the same song in
  // two albums. A tolerance compares the real lengths instead of a rounded key.
  return Math.abs(a.duration - b.duration) <= Math.max(6, longest * 0.08)
}

/** "☆LiL PEEP☆" must reach the platform as "LiL PEEP". */
export function searchTerm(value: string): string {
  return value.replace(/[^\p{L}\p{N}\s&'-]+/gu, ' ').replace(/\s+/g, ' ').trim() || value
}

/** Exact key match, otherwise a containment match — never an unrelated first search hit. */
export function pickArtist<T>(list: T[], name: string, keyOf: (item: T) => string): T | undefined {
  const target = matchKey(name)
  const direct = list.find((item) => keyOf(item) === target)
  if (direct) return direct
  if (target.length < 4) return undefined
  return list.find((item) => {
    const key = keyOf(item)
    if (key.length < 4) return false
    return key.startsWith(target) || target.startsWith(key)
  })
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

async function attempt(id: SourceId, task: () => Promise<CatalogPull | null>): Promise<{ id: SourceId; value: CatalogPull | null; failed: boolean }> {
  try {
    return { id, value: await withTimeout(task(), SOURCE_TIMEOUT), failed: false }
  } catch {
    return { id, value: null, failed: true }
  }
}

type TrackSeed = Pick<Track, 'id' | 'title' | 'artist' | 'album' | 'source'> & Partial<Track>

function makeTrack(seed: TrackSeed): Track {
  return {
    genre: 'indie',
    tags: [seed.source],
    duration: 200,
    year: seed.releaseDate ? Number(seed.releaseDate.slice(0, 4)) : 2024,
    bpm: 96,
    streams: {},
    monthlyListeners: 0,
    seed: seed.id,
    ...seed,
  }
}

/* ---------- iTunes: keyless and gives the full song list of an artist ---------- */

type ItunesArtist = { artistId?: number; artistName?: string }
type ItunesSong = {
  trackId: number
  trackName: string
  collectionName?: string
  primaryGenreName?: string
  artworkUrl100?: string
  previewUrl?: string
  trackTimeMillis?: number
  trackViewUrl?: string
  releaseDate?: string
}

async function fromItunes(name: string): Promise<CatalogPull | null> {
  const search = new URL('https://itunes.apple.com/search')
  search.searchParams.set('term', searchTerm(name))
  search.searchParams.set('entity', 'musicArtist')
  search.searchParams.set('limit', '5')
  const found = await httpJson<{ results?: ItunesArtist[] }>({ url: search.toString() })
  const list = (found.results ?? []).filter((item) => item.artistId)
  const match = pickArtist(list, name, (item) => matchKey(item.artistName ?? ''))
  if (!match?.artistId) return null

  const lookup = new URL('https://itunes.apple.com/lookup')
  lookup.searchParams.set('id', String(match.artistId))
  lookup.searchParams.set('entity', 'song')
  lookup.searchParams.set('limit', '200')
  const payload = await httpJson<{ results?: ItunesSong[] }>({ url: lookup.toString() })
  const songs = (payload.results ?? []).filter((item) => item.trackId && item.trackName)
  const tracks = songs.map((item) => {
    const id = 'itunes-' + item.trackId
    return makeTrack({
      id,
      title: item.trackName,
      artist: name,
      album: (item.collectionName ?? 'Single').replace(/\s+-\s+(Single|EP)$/i, ''),
      source: 'itunes',
      seed: id,
      genre: mapItunesGenre(item.primaryGenreName),
      tags: ['itunes', (item.primaryGenreName ?? '').toLowerCase()].filter(Boolean),
      duration: Math.round((item.trackTimeMillis ?? 210000) / 1000),
      year: item.releaseDate ? Number(item.releaseDate.slice(0, 4)) : 2024,
      releaseDate: item.releaseDate,
      previewUrl: item.previewUrl,
      artworkUrl: item.artworkUrl100?.replace('100x100bb', '600x600bb'),
      externalUrl: item.trackViewUrl,
      origin: item.primaryGenreName,
    })
  })
  return tracks.length > 0 ? { tracks, source: 'itunes' } : null
}

/* ---------- SoundCloud: every upload of the account ---------- */

type SoundcloudUser = {
  id: number
  username: string
  avatar_url?: string
  followers_count?: number
}

type SoundcloudUpload = {
  id: number
  title: string
  genre?: string
  duration: number
  artwork_url?: string
  permalink_url: string
  playback_count?: number
  created_at?: string
  release_date?: string | null
  publisher_metadata?: { artist?: string; album_title?: string }
user?: { id?: number; username?: string }
}

async function fromSoundcloud(name: string, clientId: string): Promise<CatalogPull | null> {
  // SoundCloud exposes artist search at /search/users; /users?q= answers 404 and made every
  // artist page quietly lose its SoundCloud half.
  const users = new URL('https://api-v2.soundcloud.com/search/users')
  users.searchParams.set('q', searchTerm(name))
  users.searchParams.set('client_id', clientId)
  users.searchParams.set('limit', '5')
  const found = await httpJson<{ collection?: SoundcloudUser[] }>({ url: users.toString() })
  const list = (found.collection ?? []).filter((item) => item.id && item.username)
  const user = pickArtist(list, name, (item) => matchKey(item.username))
  if (!user) return null

  const tracksUrl = new URL('https://api-v2.soundcloud.com/users/' + user.id + '/tracks')
  tracksUrl.searchParams.set('client_id', clientId)
  tracksUrl.searchParams.set('limit', '200')
  const payload = await httpJson<{ collection?: SoundcloudUpload[] }>({ url: tracksUrl.toString() })
  const uploads = (payload.collection ?? []).filter((item) => item.id && item.title)
  const tracks = uploads.map((item) => {
    const id = 'sc-' + item.id
 // The publisher credit is the collaboration as the platform states it ("madk1d & VILLIAN");
 // the account name stays the profile target so a click still returns to this page.
 const credit = item.publisher_metadata?.artist?.trim()
    return makeTrack({
      id,
      title: item.title,
      artist: credit || user.username,
 mainArtist: user.username,
 official: true,
      album: item.publisher_metadata?.album_title || item.title,
      source: 'soundcloud',
      seed: id,
      genre: mapItunesGenre(item.genre),
      tags: ['soundcloud', (item.genre ?? '').toLowerCase()].filter(Boolean),
      duration: Math.round(item.duration / 1000),
      year: item.created_at ? Number(item.created_at.slice(0, 4)) : 2024,
      releaseDate: item.release_date || item.created_at,
      monthlyListeners: item.playback_count ?? 0,
      artworkUrl: item.artwork_url?.replace('-large', '-t500x500'),
      externalUrl: item.permalink_url,
    })
  })
  const avatar = user.avatar_url?.replace('-large', '-t500x500')
  return tracks.length > 0 ? { tracks, avatar, source: 'soundcloud', followers: user.followers_count } : null
}
/* ---------- SoundCloud: tracks where the artist is a guest ---------- */

/**
 * A feature lives on the host's account, so the artist profile never lists it. Search the
 * catalogue by the artist's name once and keep only what actually credits them, which is how
 * "Династия" (madk1d & VILLIAN) reaches madk1d's page even though VILLIAN uploaded it.
 */
async function fromSoundcloudCollabs(name: string, clientId: string): Promise<CatalogPull | null> {
 const target = compact(name)
 if (target.length < 3) return null
 const url = new URL('https://api-v2.soundcloud.com/search/tracks')
 url.searchParams.set('q', searchTerm(name))
 url.searchParams.set('client_id', clientId)
 url.searchParams.set('limit', '50')
 const found = await httpJson<{ collection?: SoundcloudUpload[] }>({ url: url.toString() })
 const items = (found.collection ?? []).filter((item) => {
  if (!item?.id || !item.title) return false
  const credit = item.publisher_metadata?.artist ?? ''
  const uploader = item.user?.username ?? ''
  // Publisher credit is authoritative; uploader and title catch self-released features.
  const haystack = compact(credit) + ' ' + compact(uploader) + ' ' + compact(item.title)
  if (!haystack.includes(target)) return false
  // A remix or a cover naming the artist is somebody else's take, not a feature.
  if (/\b(?:remix|cover|tribute|karaoke|slowed|sped\s?up|reverb)\b/i.test(item.title) && !compact(credit).includes(target)) return false
  return true
 })
 const tracks = items.map((item) => {
  const id = 'sc-' + item.id
  const credit = item.publisher_metadata?.artist?.trim()
  const uploader = item.user?.username?.trim() || 'SoundCloud artist'
  return makeTrack({
   id,
   title: item.title,
   artist: credit || uploader,
   mainArtist: name,
   official: Boolean(credit),
   album: item.publisher_metadata?.album_title || 'SoundCloud',
   source: 'soundcloud',
   seed: id,
   genre: mapItunesGenre(item.genre),
   tags: ['soundcloud', 'feature', (item.genre ?? '').toLowerCase()].filter(Boolean),
   duration: Math.round(item.duration / 1000),
   year: item.created_at ? Number(item.created_at.slice(0, 4)) : 2024,
   releaseDate: item.release_date || item.created_at,
   monthlyListeners: item.playback_count ?? 0,
   artworkUrl: item.artwork_url?.replace('-large', '-t500x500'),
   externalUrl: item.permalink_url,
  })
 })
 return tracks.length > 0 ? { tracks, source: 'soundcloud' } : null
}

/* ---------- Spotify: artist albums, then the tracks of each album ---------- */

type SpotifyArtist = { id: string; name: string; images?: Array<{ url: string }>; followers?: { total?: number } }
type SpotifyAlbum = { id: string; name: string; release_date?: string; album_type?: string; images?: Array<{ url: string }> }
type SpotifyAlbumTrack = { id: string; name: string; duration_ms: number; preview_url: string | null; external_urls: { spotify: string } }

async function fromSpotify(name: string, token: string): Promise<CatalogPull | null> {
  const auth = { Authorization: 'Bearer ' + token }
  const search = new URL('https://api.spotify.com/v1/search')
  search.searchParams.set('q', searchTerm(name))
  search.searchParams.set('type', 'artist')
  search.searchParams.set('limit', '5')
  const found = await httpJson<{ artists?: { items?: SpotifyArtist[] } }>({ url: search.toString(), headers: auth })
  const list = (found.artists?.items ?? []).filter((item) => item?.id)
  const artist = pickArtist(list, name, (item) => matchKey(item.name))
  if (!artist) return null

  const albumsUrl = new URL('https://api.spotify.com/v1/artists/' + artist.id + '/albums')
  albumsUrl.searchParams.set('include_groups', 'album,single')
  albumsUrl.searchParams.set('limit', '50')
  const albumsPayload = await httpJson<{ items?: SpotifyAlbum[] }>({ url: albumsUrl.toString(), headers: auth })
  const albums = (albumsPayload.items ?? []).filter((item) => item?.id).slice(0, 10)
  const collected: Track[] = []
  for (const album of albums) {
    try {
      const tracksUrl = new URL('https://api.spotify.com/v1/albums/' + album.id + '/tracks')
      tracksUrl.searchParams.set('limit', '50')
      const payload = await httpJson<{ items?: SpotifyAlbumTrack[] }>({ url: tracksUrl.toString(), headers: auth })
      for (const item of payload.items ?? []) {
        if (!item?.id) continue
        const id = 'spotify-' + item.id
        collected.push(makeTrack({
          id,
          title: item.name,
          artist: artist.name,
          album: album.name,
          source: 'spotify',
          seed: id,
          genre: mapItunesGenre(album.name),
          tags: ['spotify', album.album_type ?? 'album'],
          duration: Math.round(item.duration_ms / 1000),
          year: album.release_date ? Number(album.release_date.slice(0, 4)) : 2024,
          releaseDate: album.release_date,
          previewUrl: item.preview_url ?? undefined,
          artworkUrl: album.images?.[0]?.url,
          externalUrl: item.external_urls.spotify,
        }))
      }
    } catch { /* one broken album must not sink the artist */ }
  }
  const avatar = artist.images?.[0]?.url
  return collected.length > 0 ? { tracks: collected, avatar, source: 'spotify', followers: artist.followers?.total } : null
}

/* ---------- Yandex Music: direct albums with their tracks ---------- */

type YandexArtist = { id: number | string; name: string; cover?: { uri?: string }; stats?: { monthlyListeners?: number } }
type YandexAlbum = { id: number | string; title: string; year?: number; coverUri?: string }
type YandexAlbumTrack = { id: number | string; title: string; durationMs?: number }

async function fromYandex(name: string, token: string): Promise<CatalogPull | null> {
  const auth = { Authorization: 'OAuth ' + token }
  const search = new URL('https://api.music.yandex.net/search')
  search.searchParams.set('text', searchTerm(name))
  search.searchParams.set('type', 'artist')
  search.searchParams.set('page', '0')
  const found = await httpJson<{ result?: { artists?: { results?: YandexArtist[] } } }>({ url: search.toString(), headers: auth })
  const list = (found.result?.artists?.results ?? []).filter((item) => item?.id && item.name)
  const artist = pickArtist(list, name, (item) => matchKey(item.name))
  if (!artist) return null

  const albumsPayload = await httpJson<{ result?: YandexAlbum[] }>({
    url: 'https://api.music.yandex.net/artists/' + artist.id + '/direct-albums',
    headers: auth,
  })
  const albums = (albumsPayload.result ?? []).filter((item) => item?.id).slice(0, 10)
  const collected: Track[] = []
  for (const album of albums) {
    try {
      const payload = await httpJson<{ result?: { tracks?: YandexAlbumTrack[] } }>({
        url: 'https://api.music.yandex.net/albums/' + album.id + '/with-tracks',
        headers: auth,
      })
      for (const item of payload.result?.tracks ?? []) {
        if (!item?.id) continue
        const id = 'ym-' + item.id
        collected.push(makeTrack({
          id,
          title: item.title,
          artist: artist.name,
          album: album.title,
          source: 'yandex',
          seed: id,
          duration: Math.round((item.durationMs ?? 210000) / 1000),
          year: album.year ?? 2024,
          releaseDate: album.year ? String(album.year) : undefined,
          artworkUrl: album.coverUri ? 'https://' + album.coverUri.replace('%%', '600x600') : undefined,
          externalUrl: 'https://music.yandex.ru/track/' + item.id,
        }))
      }
    } catch { /* skip a broken album */ }
  }
  const avatar = artist.cover?.uri ? 'https://' + artist.cover.uri.replace('%%', '600x600') : undefined
  return collected.length > 0
    ? { tracks: collected, avatar, source: 'yandex', listeners: artist.stats?.monthlyListeners }
    : null
}

/** Two catalogue entries that are the same recording, however each platform spelled the title. */
export function sameSong(a: Track, b: Track): boolean {
  return latinKey(a.title) === latinKey(b.title) && sameRecording(a, b)
}

/* ---------- SoundCloud albums: uploads usually carry no album title, releases do ---------- */

type AlbumRef = { id?: number; title?: string }
type AlbumDetail = { tracks?: Array<{ id?: number }> }

async function cloudAlbum(trackId: string, clientId: string): Promise<{ title: string; ids: Set<string> } | null> {
  const refs = await withTimeout(httpJson<{ collection?: AlbumRef[] }>({
    url: 'https://api-v2.soundcloud.com/tracks/' + encodeURIComponent(trackId) + '/albums?client_id=' + encodeURIComponent(clientId),
  }), 6000)
  const album = (refs.collection ?? []).find((item) => item?.id && item.title)
  if (!album?.id || !album.title) return null
  const ids = new Set<string>()
  try {
    const detail = await withTimeout(httpJson<AlbumDetail>({
      url: 'https://api-v2.soundcloud.com/playlists/' + album.id + '?client_id=' + encodeURIComponent(clientId),
    }), 6000)
    for (const item of detail.tracks ?? []) if (item?.id) ids.add('sc-' + item.id)
  } catch { /* the title alone is already useful */ }
  return { title: album.title, ids }
}

/**
 * One upload says nothing about its release, but several uploads sharing a cover are almost always
 * one record. Ask SoundCloud for that record once per cover and give every track in it the real
 * album title, so the page shows "sexyswag" instead of five rows named after the songs.
 */
async function applyCloudAlbums(tracks: Track[], clientId: string): Promise<void> {
  const lonely = tracks.filter((track) => track.source === 'soundcloud' && !realAlbumName(track))
  if (lonely.length < 2) return
  const clusters = new Map<string, Track[]>()
  for (const track of lonely) {
    const key = (coverKey(track.artworkUrl) || track.id) + '|' + (track.releaseDate ?? String(track.year)).slice(0, 10)
    const list = clusters.get(key)
    if (list) list.push(track)
    else clusters.set(key, [track])
  }
  const groups = [...clusters.values()].filter((list) => list.length > 1).slice(0, 6)
  await Promise.all(groups.map(async (group) => {
    try {
      const album = await cloudAlbum(group[0].id.replace(/^sc-/, ''), clientId)
      if (!album) return
      for (const track of tracks) {
        if (track.source !== 'soundcloud' || realAlbumName(track)) continue
        if (album.ids.has(track.id) || group.some((item) => item.id === track.id)) track.album = album.title
      }
    } catch { /* a blocked album lookup leaves the track a single */ }
  }))
}

/* ---------- merge, cache, load ---------- */

const PREFERENCE: Record<SourceId, number> = { soundcloud: 0, spotify: 1, yandex: 2, itunes: 3, leefy: 4, youtube: 5 }

function score(track: Track, cloudPlayable: boolean): number {
  const playable = Boolean(track.previewUrl) || (track.source === 'soundcloud' && cloudPlayable)
  return (playable ? 0 : 100) + PREFERENCE[track.source]
}

export function mergeCatalog(name: string, pulls: CatalogPull[], cloudPlayable: boolean): ArtistCatalog {
  const byTitle = new Map<string, Track[]>()
  for (const pull of pulls) {
    for (const track of pull.tracks) {
      const key = latinKey(track.title) || track.id
      const bucket = byTitle.get(key)
      if (!bucket) {
        byTitle.set(key, [track])
        continue
      }
      const existing = bucket.find((item) => sameRecording(item, track))
      if (!existing) {
        bucket.push(track)
        continue
      }
      const index = bucket.indexOf(existing)
      const winner = score(track, cloudPlayable) < score(existing, cloudPlayable) ? track : existing
      const loser = winner === track ? existing : track
      bucket[index] = {
        ...winner,
        // A SoundCloud upload names the release after the song; the same recording from iTunes
        // knows the real album, and that is what the artist page must show.
        album: realAlbumName(winner) || realAlbumName(loser) || winner.album,
        // Keep the SoundCloud id of the losing copy: the player can ask for the real stream
        // straight away instead of searching SoundCloud by title on every play.
        cloudId: winner.cloudId ?? (winner.source !== 'soundcloud' && loser.source === 'soundcloud'
          ? loser.id.replace(/^sc-/, '')
          : undefined),
        releaseDate: winner.releaseDate ?? loser.releaseDate,
        artworkUrl: winner.artworkUrl ?? loser.artworkUrl,
        // Never lend an iTunes 30 s preview to a SoundCloud track: the player trusted it and cut
        // full songs at half a minute. A preview may wait in fallbackUrl for the case where the
        // SoundCloud stream itself is blocked.
        previewUrl: winner.previewUrl ?? (winner.source === loser.source ? loser.previewUrl : undefined),
        fallbackUrl: winner.fallbackUrl
          ?? (winner.source === 'soundcloud' ? loser.previewUrl : undefined)
          ?? (winner.source === loser.source ? loser.previewUrl : undefined),
        monthlyListeners: Math.max(winner.monthlyListeners, loser.monthlyListeners),
      }
    }
  }

  const tracks = [...byTitle.values()].flat().sort((a, b) => b.year - a.year || b.monthlyListeners - a.monthlyListeners)

  const avatar = pulls.find((pull) => pull.avatar)?.avatar
  const followers = Math.max(0, ...pulls.map((pull) => pull.followers ?? 0)) || undefined
  const listeners = Math.max(0, ...pulls.map((pull) => pull.listeners ?? 0)) || undefined
 // One row per platform that answered with either number; platforms without a published
 // figure stay out instead of being filled with a guess.
 const statsBySource = new Map<SourceId, ArtistStat>()
 for (const pull of pulls) {
 if (!pull.followers && !pull.listeners) continue
 const current = statsBySource.get(pull.source)
 statsBySource.set(pull.source, {
 source: pull.source,
 followers: Math.max(current?.followers ?? 0, pull.followers ?? 0) || undefined,
 listeners: Math.max(current?.listeners ?? 0, pull.listeners ?? 0) || undefined,
 })
 }
 const stats = [...statsBySource.values()]
  return {
    key: normalizeName(name),
    name,
    avatar,
    followers,
    listeners,
 stats,
    tracks,
    sources: [...new Set(pulls.map((pull) => pull.source))],
    failed: [],
    fetchedAt: Date.now(),
  }
}

export function readCatalogCache(): Record<string, ArtistCatalog> {
  try {
    localStorage.removeItem('leefy.artistcatalog.v1')
    localStorage.removeItem('leefy.artistcatalog.v2')
    localStorage.removeItem('leefy.artistcatalog.v3')
    localStorage.removeItem('leefy.artistcatalog.v4')
    localStorage.removeItem('leefy.artistcatalog.v5')
    localStorage.removeItem('leefy.artistcatalog.v6')
    localStorage.removeItem('leefy.artistcatalog.v7')
    localStorage.removeItem('leefy.artistcatalog.v8')
localStorage.removeItem('leefy.artistcatalog.v9')
 localStorage.removeItem('leefy.artistcatalog.v10')
 localStorage.removeItem('leefy.artistcatalog.v11')
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, ArtistCatalog>
    if (!parsed || typeof parsed !== 'object') return {}
    const now = Date.now()
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value && now - value.fetchedAt < CACHE_TTL))
  } catch {
    return {}
  }
}

export function cachedCatalog(name: string): ArtistCatalog | undefined {
  return readCatalogCache()[normalizeName(name)]
}

function writeCatalogCache(catalog: ArtistCatalog): void {
  try {
    const next = { ...readCatalogCache(), [catalog.key]: catalog }
    const entries = Object.entries(next)
      .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
      .slice(0, CACHE_LIMIT)
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch { /* storage may be full */ }
}

export async function loadArtistCatalog(name: string, credentials: SourceCredentials): Promise<ArtistCatalog> {
  const cached = cachedCatalog(name)
  if (cached && cached.tracks.length > 0) return cached

  const tasks: Array<Promise<{ id: SourceId; value: CatalogPull | null; failed: boolean }>> = [
    attempt('itunes', () => fromItunes(name)),
  ]
  if (credentials.soundcloud) tasks.push(attempt('soundcloud', async () => {
 // The profile lists what the artist uploaded; a guest verse lives on the host's account.
 // Both searches are cheap and independent, so run them together and merge by id.
 const clientId = credentials.soundcloud as string
 const [uploads, collabs] = await Promise.all([
 fromSoundcloud(name, clientId),
 fromSoundcloudCollabs(name, clientId).catch(() => null),
 ])
 if (!uploads) return collabs
 if (!collabs) return uploads
 const seen = new Set(uploads.tracks.map((track) => track.id))
 const extra = collabs.tracks.filter((track) => !seen.has(track.id))
 return extra.length > 0 ? { ...uploads, tracks: [...uploads.tracks, ...extra] } : uploads
 }))
  if (credentials.spotify) tasks.push(attempt('spotify', () => fromSpotify(name, credentials.spotify as string)))
  if (credentials.yandex) tasks.push(attempt('yandex', () => fromYandex(name, credentials.yandex as string)))

  const settled = await Promise.all(tasks)
  const pulls = settled.map((item) => item.value).filter((pull): pull is CatalogPull => Boolean(pull))
  const catalog = mergeCatalog(name, pulls, Boolean(credentials.soundcloud))
  if (credentials.soundcloud) await applyCloudAlbums(catalog.tracks, credentials.soundcloud)
 // iTunes stays useful for album and genre metadata, but a row that can only play thirty
 // seconds must never reach the page queue. Duplicates already kept their full-length copy.
 catalog.tracks = catalog.tracks.filter((track) => track.source !== 'itunes')
  catalog.failed = [...new Set(settled.filter((item) => item.failed).map((item) => item.id))]
  writeCatalogCache(catalog)
  return catalog
}
