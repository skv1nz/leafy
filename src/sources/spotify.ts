import type { Track } from '../data/types'
import { httpJson } from '../lib/net'
import { mapItunesGenre } from './itunes'
import type { SourceAdapter } from './types'

const PAGE_SIZE = 20

type SpotifyTrack = {
  id: string
  name: string
  artists: Array<{ name: string }>
  album: { name: string; images: Array<{ url: string }>; release_date?: string }
  duration_ms: number
  preview_url: string | null
  external_urls: { spotify: string }
  popularity?: number
}

function toTrack(item: SpotifyTrack): Track {
  const genre = mapItunesGenre(item.album.name)
  return {
    id: `spotify-${item.id}`,
    title: item.name,
    artist: item.artists.map((a) => a.name).join(', '),
 mainArtist: item.artists[0]?.name,
    album: item.album.name,
    genre,
    tags: ['spotify', ...(item.popularity ? [`popularity ${item.popularity}`] : [])],
    source: 'spotify',
    seed: `spotify-${item.id}`,
    duration: Math.round(item.duration_ms / 1000),
    year: item.album.release_date ? Number(item.album.release_date.slice(0, 4)) : 2024,
    bpm: 100,
    streams: {},
    monthlyListeners: 0,
    previewUrl: item.preview_url ?? undefined,
    artworkUrl: item.album.images[0]?.url,
    externalUrl: item.external_urls.spotify,
  }
}

async function fetchPage(query: string, token: string, offset: number): Promise<{ tracks: Track[]; hasMore: boolean }> {
  const url = new URL('https://api.spotify.com/v1/search')
  url.searchParams.set('q', query)
  url.searchParams.set('type', 'track')
  url.searchParams.set('limit', String(PAGE_SIZE))
  if (offset > 0) url.searchParams.set('offset', String(offset))
  const payload = await httpJson<{ tracks: { items: SpotifyTrack[]; next?: string | null } }>({
    url: url.toString(),
    headers: { Authorization: `Bearer ${token}` },
  })
  const items = payload.tracks.items.filter((item) => item?.id)
  return { tracks: items.map(toTrack), hasMore: Boolean(payload.tracks.next) && items.length > 0 }
}

export const spotifySource: SourceAdapter = {
  id: 'spotify',
  label: 'Spotify',
  color: '#3ddc84',
  needsKey: true,
  hint: { ru: 'Нужен access token из Spotify Developer Dashboard', en: 'Needs an access token from the Spotify Developer Dashboard' },
  async search(query, credentials) {
    if (!credentials.spotify) throw new Error('no token')
    return (await fetchPage(query, credentials.spotify, 0)).tracks
  },
  async more(query, credentials, cursor) {
    if (!credentials.spotify) throw new Error('no token')
    const offset = cursor === 'next' ? PAGE_SIZE : Number(cursor) || 0
    const page = await fetchPage(query, credentials.spotify, offset)
    return { tracks: page.tracks, next: page.hasMore ? offset + PAGE_SIZE : null }
  },
}
