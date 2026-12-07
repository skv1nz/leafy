import type { Track } from '../data/types'
import type { Credentials } from '../state/store'
import type { SourceAdapter } from './types'
import { httpJson } from '../lib/net'

// The ordinary youtube.com search mixes in 25-minute uploads, podcasts and reaction clips.
// The WEB_REMIX endpoint behind music.youtube.com returns actual songs; the params value asks
// for the "Songs" tab instead of albums, playlists and videos.
const SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false'
const SONGS_PARAMS = 'EgWKAQIIAWoKEAkQChAFEAMQBA%3D%3D'
const CLIENT = { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' }
const MAX_SONG_SECONDS = 15 * 60

type Runs = { runs?: Array<{ text?: string }> }
type Thumb = { url?: string }
type FlexColumn = {
  musicResponsiveListItemFlexColumnRenderer?: { text?: Runs }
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
    const payload = await post({ context: { client: CLIENT }, query, params: SONGS_PARAMS })
    const items: MusicRenderer[] = []
    collect(payload, items)
    const tokens: string[] = []
    collectTokens(payload, tokens)
    cachedQuery = query
    cachedToken = tokens.length > 0 ? tokens[tokens.length - 1] : ''
    return toTracks(items)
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
