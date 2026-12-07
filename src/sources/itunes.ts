import type { Track } from '../data/types'
import { httpJson } from '../lib/net'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import type { SourceAdapter } from './types'

const PAGE_SIZE = 20

type ItunesResult = {
  trackId: number
  trackName: string
  artistName: string
  collectionName?: string
  primaryGenreName?: string
  artworkUrl100?: string
  previewUrl?: string
  trackTimeMillis?: number
  trackViewUrl?: string
  releaseDate?: string
}

const GENRE_HINTS: Array<[RegExp, GenreKey]> = [
  [/ambient/i, 'ambient'],
  [/downtempo|chill|trip/i, 'downtempo'],
  [/house|dance|electronic|edm|electronica|club|электрон/i, 'house'],
  [/break|big beat/i, 'breaks'],
  [/hip-hop|rap|hip hop|trap|drill|phonk|cloud rap|рэп|хип[- ]?хоп|хип/i, 'hiphop'],
 [/experimental|alternative|noise|post[- ]?punk|эксперимент|альтернатив/i, 'indie'],
  [/jazz/i, 'jazzhop'],
  [/shoegaze|dreampop|dream pop/i, 'shoegaze'],
  [/synth|retro|vapor/i, 'synthwave'],
  [/drum|bass|dnb/i, 'dnb'],
  [/lo-fi|lofi|chillhop/i, 'lofi'],
  [/techno|minimal|industrial/i, 'techno'],
  [/pop|indie/i, 'indie'],
]

export function mapItunesGenre(value: string | undefined): GenreKey {
  if (!value) return 'indie'
  for (const [pattern, genre] of GENRE_HINTS) {
    if (pattern.test(value)) return genre
  }
  return 'indie'
}

function toTrack(item: ItunesResult): Track {
  const genre = mapItunesGenre(item.primaryGenreName)
  const id = `itunes-${item.trackId}`
  return {
    id,
    title: item.trackName,
    artist: item.artistName,
    album: item.collectionName ?? 'Single',
    genre,
    tags: [GENRE_LABELS[genre].en.toLowerCase(), (item.primaryGenreName ?? '').toLowerCase()].filter(Boolean),
    source: 'itunes',
    seed: id,
    // iTunes gives the full length in trackTimeMillis; the 30 s preview used to overwrite it,
    // so every iTunes row claimed to be half a minute long.
    duration: Math.round((item.trackTimeMillis ?? 210000) / 1000),
    year: item.releaseDate ? Number(item.releaseDate.slice(0, 4)) : 2024,
    bpm: 96,
    streams: {},
    monthlyListeners: 0,
    previewUrl: item.previewUrl,
    artworkUrl: item.artworkUrl100 ? item.artworkUrl100.replace('100x100bb', '600x600bb') : undefined,
    externalUrl: item.trackViewUrl,
    origin: item.primaryGenreName,
  }
}

async function fetchPage(query: string, offset: number, limit = PAGE_SIZE): Promise<{ tracks: Track[]; hasMore: boolean }> {
  const url = new URL('https://itunes.apple.com/search')
  url.searchParams.set('term', query)
  url.searchParams.set('media', 'music')
  url.searchParams.set('entity', 'song')
  url.searchParams.set('limit', String(limit))
  if (offset > 0) url.searchParams.set('offset', String(offset))
  const payload = await httpJson<{ results?: ItunesResult[] }>({ url: url.toString() })
  const results = (payload.results ?? []).filter((item) => item.trackId && item.trackName)
  return { tracks: results.map(toTrack), hasMore: results.length >= limit }
}

// iTunes is metadata and a last-resort preview, never the product. Two pages of results are
// plenty for filling album names and artwork; twenty pages only made the artist page wait.
const MAX_ITUNES = 40
let cacheKey = ''
let knownIds = new Set<string>()

export const itunesSource: SourceAdapter = {
  id: 'itunes',
  label: 'iTunes',
  color: '#c47bff',
  needsKey: false,
  hint: { ru: 'Работает без ключа, 30-секундные превью', en: 'No key needed, 30 second previews' },
  async search(query) {
    const page = await fetchPage(query, 0)
    cacheKey = query
    knownIds = new Set(page.tracks.map((track) => track.id))
    return page.tracks
  },
  async more(query) {
    // The iTunes search endpoint ignores `offset`, so the next page comes from a bigger `limit`.
    if (cacheKey !== query) {
      cacheKey = query
      knownIds = new Set()
    }
    const limit = Math.min(MAX_ITUNES, knownIds.size + 30)
    const page = await fetchPage(query, 0, limit)
    const fresh = page.tracks.filter((track) => !knownIds.has(track.id))
    for (const track of fresh) knownIds.add(track.id)
    const exhausted = fresh.length === 0 || knownIds.size >= MAX_ITUNES
    return { tracks: fresh, next: exhausted ? null : knownIds.size }
  },
}
