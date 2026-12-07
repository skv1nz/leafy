import type { Track } from '../data/types'
import type { Credentials } from '../state/store'
import type { SourceAdapter } from './types'
import { httpJson } from '../lib/net'

// The ordinary youtube.com search mixes in 25-minute uploads, podcasts and reaction clips, so
// the songs of the WEB_REMIX endpoint behind music.youtube.com are asked for first. Its own
// "Songs" filter is dead: every fixed params blob it ships now answers with profiles, playlists
// and podcasts, or with nothing at all. An unfiltered request is the one that still returns
// song rows, so that is the main call, and the ordinary video search fills the rest.
const SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false'
const VIDEO_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false'
const CLIENT = { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' }
const VIDEO_CLIENT = { clientName: 'WEB', clientVersion: '2.20240304.00.00', hl: 'ru', gl: 'RU' }
// A song, not a set: uploads past this length are mixes, live sets and full albums.
const MAX_SONG_SECONDS = 12 * 60
/** How long the wave waits for a search before it ranks what already arrived. */
const SEARCH_BUDGET_MS = 2500

type Runs = { runs?: Array<{ text?: string }> }
type Thumb = { url?: string }
type FlexColumn = {
  musicResponsiveListItemFlexColumnRenderer?: { text?: Runs }
}
type VideoRenderer = {
  videoId?: string
  title?: Runs
  lengthText?: { simpleText?: string }
  ownerText?: Runs
  longBylineText?: Runs
  publishedTimeText?: { simpleText?: string }
}

type MusicRenderer = {
  flexColumns?: FlexColumn[]
  subtitle?: Runs
  thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Thumb[] } } }
  overlay?: {
    musicItemThumbnailOverlayRenderer?: {
      content?: {
        musicPlayButtonRenderer?: {
          playNavigationEndpoint?: {
            watchEndpoint?: {
              videoId?: string
              watchEndpointMusicSupportedConfigs?: {
                watchEndpointMusicConfig?: { musicVideoType?: string }
              }
            }
          }
        }
      }
    }
  }
  playlistItemData?: { videoId?: string }
}

function collect(node: unknown, out: MusicRenderer[]): void {
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  const renderer = record.musicResponsiveListItemRenderer as MusicRenderer | undefined
  if (renderer && typeof renderer === 'object') out.push(renderer)
  for (const key of Object.keys(record)) collect(record[key], out)
}

function collectVideos(node: unknown, out: VideoRenderer[]): void {
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  const renderer = record.videoRenderer as VideoRenderer | undefined
  if (renderer && typeof renderer === 'object') out.push(renderer)
  for (const key of Object.keys(record)) collectVideos(record[key], out)
}

function collectTokens(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  const command = record.continuationCommand as { token?: string } | undefined
  if (command?.token) out.push(command.token)
  for (const key of Object.keys(record)) collectTokens(record[key], out)
}

function runsText(value?: Runs): string {
  return (value?.runs ?? []).map((run) => run.text ?? '').join('').trim()
}

function parseClock(value: string): number {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return 0
  if (match[3]) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return Number(match[1]) * 60 + Number(match[2])
}

function videoIdOf(item: MusicRenderer): string {
  return item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
    ?.playNavigationEndpoint?.watchEndpoint?.videoId || item.playlistItemData?.videoId || ''
}

function mainArtistOf(artist: string): string {
  return artist.split(/\s*,\s*|\s+и\s+/i)[0]?.trim() || artist.trim()
}

function toTracks(items: MusicRenderer[]): Track[] {
  const tracks: Track[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const id = videoIdOf(item)
    const columns = (item.flexColumns ?? []).map((column) => runsText(column.musicResponsiveListItemFlexColumnRenderer?.text))
    const title = columns[0] ?? ''
    if (!id || !title || seen.has(id)) continue
    const kind = item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType
    if (kind === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE') continue

    const details = (columns[1] ?? '').split(/\s*•\s*/).filter(Boolean)
    const time = details[details.length - 1] ?? ''
    const duration = parseClock(time)
    // A song search can still contain a full-album upload; keep the list to actual songs.
    if (duration > MAX_SONG_SECONDS) continue
    const artist = details[0]?.trim() || 'YouTube Music'
    const album = details.length > 2 ? details.slice(1, -1).join(' • ') : 'YouTube Music'
    // Song rows only carry title, artist, album and a clock. The subtitle sometimes keeps the
    // album description ("Album • 2024"), which is a useful hint for the genre guesser.
    const subtitle = runsText(item.subtitle)

    seen.add(id)
    tracks.push({
      id: `yt-${id}`,
      title,
      artist,
      mainArtist: mainArtistOf(artist),
      album,
      genre: 'pop',
      descriptors: [subtitle, album].filter(Boolean),
      tags: ['youtube', 'music'],
      source: 'youtube',
      seed: `yt:${id}`,
      duration,
      year: new Date().getFullYear(),
      bpm: 0,
      streams: {},
      monthlyListeners: 0,
      artworkUrl: item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)[0]?.url,
      externalUrl: `https://music.youtube.com/watch?v=${id}`,
      origin: 'YouTube Music',
    })
    if (tracks.length >= 20) break
  }
  return tracks
}

function videoTitle(value?: Runs): string {
  return (value?.runs ?? []).map((run) => run.text ?? '').join('').trim()
}

/** Ordinary YouTube video results, which carry a real length and the channel that posted them. */
function videosToTracks(items: VideoRenderer[]): Track[] {
  const tracks: Track[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const id = item.videoId
    const title = videoTitle(item.title)
    if (!id || !title || seen.has(id)) continue
    const duration = parseClock(item.lengthText?.simpleText ?? '')
    // Live streams, premieres, full albums and hour-long DJ mixes have no small clock.
    if (!duration || duration > MAX_SONG_SECONDS) continue
    // "Artist - Title" is how a channel named after the production posts its own songs, and the
    // left side is then the real credit rather than a video description.
    const prefix = /^(.{2,60}?)\s+[-–—|]\s+(.{2,})$/u.exec(title)
    const channel = videoTitle(item.ownerText) || videoTitle(item.longBylineText) || 'YouTube'
    let artist = channel
    let name = title
    if (prefix && prefix[1].split(/\s+/).length <= 5 && /\p{L}/u.test(prefix[1])) {
      artist = prefix[1].trim()
      name = prefix[2].trim()
    }
    seen.add(id)
    tracks.push({
      id: `yt-${id}`,
      title: name,
      artist,
      mainArtist: mainArtistOf(artist),
      album: 'YouTube',
      genre: 'pop',
      descriptors: [channel],
      tags: ['youtube', 'music'],
      source: 'youtube',
      seed: `yt:${id}`,
      duration,
      year: new Date().getFullYear(),
      bpm: 0,
      streams: {},
      monthlyListeners: 0,
      // Every video has a thumbnail at this predictable address, so no extra field is needed.
      artworkUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      externalUrl: `https://music.youtube.com/watch?v=${id}`,
      origin: 'YouTube',
    })
    if (tracks.length >= 20) break
  }
  return tracks
}

let cachedQuery = ''
let cachedToken = ''

async function post(body: unknown): Promise<unknown> {
  return httpJson<unknown>({
    url: SEARCH_URL,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export const youtubeSource: SourceAdapter = {
  id: 'youtube',
  label: 'YouTube Music',
  color: '#ff4d4d',
  needsKey: false,
  hint: { ru: 'Поиск без ключа, воспроизведение в отдельном окне', en: 'No key, plays in a separate window' },
  async search(query: string, _credentials: Credentials): Promise<Track[]> {
    const catalogue = post({ context: { client: CLIENT }, query }).then((payload) => {
      const items: MusicRenderer[] = []
      collect(payload, items)
      const tokens: string[] = []
      collectTokens(payload, tokens)
      cachedQuery = query
      cachedToken = tokens.length > 0 ? tokens[tokens.length - 1] : ''
      return toTracks(items)
    }).catch(() => [] as Track[])
    const videos = Promise.resolve()
      .then(() => httpJson<unknown>({
        url: VIDEO_SEARCH_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: VIDEO_CLIENT }, query }),
      }))
      .then((payload) => {
        const items: VideoRenderer[] = []
        collectVideos(payload, items)
        return videosToTracks(items)
      })
      .catch(() => [] as Track[])
    // A search that takes longer than the wave's patience only delays every other query, so the
    // slow half does not hold the result back; from what arrives in time, songs win.
    const first = await Promise.race([
      catalogue.then((songs) => ({ songs })),
      videos.then((clips) => ({ clips })),
      new Promise<{ timeout: true }>((resolve) => setTimeout(() => resolve({ timeout: true } as { timeout: true }), SEARCH_BUDGET_MS)),
    ])
    const merged = 'songs' in first && first.songs ? first.songs : ('clips' in first && first.clips ? first.clips : [])
    const ids = new Set(merged.map((track) => track.title.toLowerCase() + '|' + track.artist.toLowerCase()))
    // Whatever the slow half finds joins the answer, minus the same recording twice.
    for (const track of [...(await catalogue), ...(await videos)]) {
      const key = track.title.toLowerCase() + '|' + track.artist.toLowerCase()
      if (ids.has(key)) continue
      ids.add(key)
      merged.push(track)
    }
    return merged
  },
  async more(query, _credentials, cursor) {
    const explicit = cursor === 'next' ? '' : String(cursor || '')
    const token = explicit || (cachedQuery === query ? cachedToken : '')
    if (!token) return { tracks: [], next: null }
    const payload = await post({ context: { client: CLIENT }, continuation: token })
    const items: MusicRenderer[] = []
    collect(payload, items)
    const tokens: string[] = []
    collectTokens(payload, tokens)
    const tracks = toTracks(items)
    const nextToken = tokens.length > 0 ? tokens[tokens.length - 1] : ''
    const next = tracks.length > 0 && nextToken && nextToken !== token ? nextToken : null
    if (cachedQuery === query) cachedToken = nextToken
    return { tracks, next }
  },
}
