import type { Track } from '../data/types'
import { httpJson } from '../lib/net'
import { mapItunesGenre } from './itunes'
import type { SourceAdapter } from './types'

const PAGE_SIZE = 20

type YandexTrack = {
  id: string | number
  title: string
  artists?: Array<{ name: string }>
  albums?: Array<{ title: string; coverUri?: string; year?: number }>
  durationMs?: number
  genre?: string
}

function cover(uri?: string): string | undefined {
  if (!uri) return undefined
  return `https://${uri.replace('%%', '600x600')}`
}

function toTrack(item: YandexTrack): Track {
  const album = item.albums?.[0]
  const genre = mapItunesGenre(item.genre)
  return {
    id: `ym-${item.id}`,
    title: item.title,
    artist: (item.artists ?? []).map((a) => a.name).join(', '),
 mainArtist: item.artists?.[0]?.name,
    album: album?.title ?? 'Яндекс Музыка',
    genre,
    tags: ['yandex', ...(item.genre ? [item.genre.toLowerCase()] : [])],
    source: 'yandex',
    seed: `ym-${item.id}`,
    duration: Math.round((item.durationMs ?? 210000) / 1000),
    year: album?.year ?? 2024,
    bpm: 96,
    streams: {},
    monthlyListeners: 0,
    artworkUrl: cover(album?.coverUri),
    externalUrl: `https://music.yandex.ru/track/${item.id}`,
  }
}

async function fetchPage(query: string, token: string, page: number): Promise<{ tracks: Track[]; hasMore: boolean }> {
  const url = new URL('https://api.music.yandex.net/search')
  url.searchParams.set('text', query)
  url.searchParams.set('type', 'all')
  url.searchParams.set('page', String(page))
  const payload = await httpJson<{
    result?: { tracks?: { results?: YandexTrack[]; total?: number } }
  }>({ url: url.toString(), headers: { Authorization: `OAuth ${token}` } })
  const results = payload.result?.tracks?.results ?? []
  const items = results.filter((item) => item?.id && item.title).slice(0, PAGE_SIZE)
  const total = payload.result?.tracks?.total ?? 0
  const consumed = (page + 1) * PAGE_SIZE
  const hasMore = items.length >= PAGE_SIZE && (total === 0 || consumed < total)
  return { tracks: items.map(toTrack), hasMore }
}

export const yandexSource: SourceAdapter = {
  id: 'yandex',
  label: 'Яндекс Музыка',
  color: '#ffcc00',
  needsKey: true,
  hint: { ru: 'Нужен OAuth-токен Яндекс Музыки (неофициальный API)', en: 'Needs a Yandex Music OAuth token (unofficial API)' },
  async search(query, credentials) {
    if (!credentials.yandex) throw new Error('no token')
    return (await fetchPage(query, credentials.yandex, 0)).tracks
  },
  async more(query, credentials, cursor) {
    if (!credentials.yandex) throw new Error('no token')
    const page = cursor === 'next' ? 1 : (Number(cursor) || 0) + 1
    const result = await fetchPage(query, credentials.yandex, page)
    return { tracks: result.tracks, next: result.hasMore ? page : null }
  },
}
