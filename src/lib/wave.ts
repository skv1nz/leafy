import type { GenreKey } from '../data/genres'
import type { Track } from '../data/types'
import { dedupeTracks, isJunkTrack } from '../sources'

export type MoodKey = 'auto' | 'calm' | 'happy' | 'sad' | 'energy' | 'night' | 'focus'
export type WaveMode = 'mix' | 'familiar' | 'new'

type Affinity = { name: string; weight: number }

export type Taste = {
  topGenres: GenreKey[]
  topArtists: string[]
  topArtist: string | null
  genreWeights: Affinity[]
  artistWeights: Affinity[]
  plays: number
  liked: number
  minutes: number
  sources: number
}

type Weights = { genre: Map<string, number>; artist: Map<string, number> }

const GENRE_EN: Record<GenreKey, string> = {
  downtempo: 'downtempo',
  dreampop: 'dream pop',
  ambient: 'ambient',
  lofi: 'lofi',
  synthwave: 'synthwave',
  indie: 'indie',
  hiphop: 'hip hop',
  house: 'house',
  shoegaze: 'shoegaze',
  jazzhop: 'jazz hop',
  breaks: 'breaks',
  dnb: 'drum and bass',
  techno: 'techno',
}

const MOOD_GENRES: Record<Exclude<MoodKey, 'auto'>, GenreKey[]> = {
  calm: ['ambient', 'downtempo', 'dreampop', 'lofi', 'shoegaze'],
  happy: ['indie', 'house', 'jazzhop', 'dreampop', 'breaks'],
  sad: ['shoegaze', 'dreampop', 'ambient', 'lofi', 'downtempo'],
  energy: ['techno', 'dnb', 'breaks', 'house', 'hiphop'],
  night: ['synthwave', 'dnb', 'techno', 'downtempo', 'shoegaze'],
  focus: ['jazzhop', 'ambient', 'lofi', 'downtempo', 'dreampop'],
}

// Records that sit next to each other in real listening sessions. This is a taste map, not a
// copy of somebody's catalogue: it only widens the search around a genre the listener returns to.
const GENRE_NEIGHBORS: Record<GenreKey, GenreKey[]> = {
  downtempo: ['lofi', 'ambient', 'dreampop', 'jazzhop'],
  dreampop: ['shoegaze', 'indie', 'downtempo', 'ambient'],
  ambient: ['downtempo', 'lofi', 'dreampop', 'jazzhop'],
  lofi: ['jazzhop', 'downtempo', 'ambient', 'hiphop'],
  synthwave: ['downtempo', 'techno', 'house', 'shoegaze'],
  indie: ['dreampop', 'shoegaze', 'house', 'breaks'],
  hiphop: ['lofi', 'jazzhop', 'breaks', 'house'],
  house: ['techno', 'breaks', 'indie', 'dnb'],
  shoegaze: ['dreampop', 'indie', 'ambient', 'downtempo'],
  jazzhop: ['lofi', 'hiphop', 'downtempo', 'ambient'],
  breaks: ['dnb', 'house', 'hiphop', 'techno'],
  dnb: ['breaks', 'techno', 'house', 'synthwave'],
  techno: ['house', 'dnb', 'breaks', 'synthwave'],
}

const MOOD_QUERIES: Record<Exclude<MoodKey, 'auto'>, string[]> = {
  calm: ['calm ambient', 'quiet dream pop', 'slow lofi'],
  happy: ['feel good indie', 'sunny indie pop', 'warm house'],
  sad: ['sad indie', 'melancholic dream pop', 'sad lofi'],
  energy: ['energetic house', 'drum and bass mix', 'driving techno'],
  night: ['night drive synthwave', 'late night electronic', 'midnight dnb'],
  focus: ['instrumental jazzhop', 'focus ambient', 'study beats instrumental'],
}

function hash(seed: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

function bump(map: Map<string, number>, key: string, amount: number): void {
  if (!key) return
  map.set(key, (map.get(key) ?? 0) + amount)
}

function ranked(map: Map<string, number>, limit: number): Affinity[] {
  return [...map.entries()]
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, weight]) => ({ name, weight }))
}

/** Genres, artists and listening time the listener actually returns to. */
export function buildTaste(known: Track[], liked: string[], history: string[], plays: Record<string, number>, listenSeconds?: number): Taste {
  const byId = new Map(known.map((track) => [track.id, track]))
  const weights: Weights = { genre: new Map(), artist: new Map() }

  // The saved library is a weak signal: a track can be imported and never played. History, likes
  // and repeat plays below carry the actual taste.
  for (const track of known) {
    bump(weights.genre, track.genre, 0.12)
    bump(weights.artist, (track.mainArtist ?? track.artist).toLowerCase(), 0.08)
  }
  for (const [index, id] of history.entries()) {
    const track = byId.get(id)
    if (!track) continue
    const amount = Math.max(0.25, 1.6 - index * 0.035)
    bump(weights.genre, track.genre, amount)
    bump(weights.artist, (track.mainArtist ?? track.artist).toLowerCase(), amount)
  }
  for (const id of liked) {
    const track = byId.get(id)
    if (!track) continue
    bump(weights.genre, track.genre, 2.4)
    bump(weights.artist, (track.mainArtist ?? track.artist).toLowerCase(), 1.8)
  }
  let total = 0
  let minutes = (listenSeconds ?? 0) / 60
  for (const [id, count] of Object.entries(plays)) {
    const track = byId.get(id)
    if (!track) continue
    total += count
    // Duration only as a fallback for callers that do not measure listening time.
    if (listenSeconds === undefined) minutes += (count * track.duration) / 60
    // The tenth replay says less about taste than the first ten different tracks.
    const amount = Math.min(8, Math.log2(count + 1) * 2)
    bump(weights.genre, track.genre, amount)
    bump(weights.artist, (track.mainArtist ?? track.artist).toLowerCase(), amount * 0.9)
  }

  const genreWeights = ranked(weights.genre, 10).filter((entry) => entry.name in GENRE_EN)
  const topGenres = genreWeights.slice(0, 4).map((entry) => entry.name as GenreKey)
  const artistWeights = ranked(weights.artist, 12)
  const topArtists: string[] = []
  for (const entry of artistWeights) {
    const original = known.find((track) => (track.mainArtist ?? track.artist).toLowerCase() === entry.name)
    const name = original?.mainArtist ?? original?.artist
    if (name && !topArtists.includes(name)) topArtists.push(name)
    if (topArtists.length >= 8) break
  }
  return {
    topGenres,
    topArtists,
    topArtist: topArtists[0] ?? null,
    genreWeights,
    artistWeights,
    plays: total,
    liked: liked.length,
    minutes: Math.round(minutes),
    sources: new Set(known.map((track) => track.source)).size,
  }
}

/**
 * Time of day sets the starting point; the last few tracks can pull it elsewhere. The result is
 * stable for a given history and day, so the page never flips mood between two renders.
 */
export function pickAutoMood(history: string[], known: Track[], now = new Date()): Exclude<MoodKey, 'auto'> {
  const hour = now.getHours()
  const base: Exclude<MoodKey, 'auto'> = hour >= 23 || hour < 6 ? 'night' : hour < 11 ? 'calm' : hour < 16 ? 'focus' : hour < 20 ? 'happy' : 'sad'
  const byId = new Map(known.map((track) => [track.id, track]))
  const recent = history.slice(0, 3).map((id) => byId.get(id)?.genre).filter(Boolean) as GenreKey[]
  if (recent.length === 0) return base
  const energy = recent.filter((genre) => ['techno', 'dnb', 'breaks', 'house', 'hiphop'].includes(genre)).length
  const soft = recent.filter((genre) => ['ambient', 'lofi', 'dreampop', 'shoegaze', 'downtempo'].includes(genre)).length
  if (energy >= 2) return 'energy'
  if (soft >= 2) return hour >= 18 || hour < 6 ? 'sad' : 'calm'
  return base
}

/**
 * Queries for one branch of the tree. "Familiar" starts at an artist the listener returns to,
 * "new" walks to a neighbouring genre, and "mix" asks for both. The page fetches the first few
 * entries in parallel and ranks the union, so one weak search cannot empty the whole wave.
 */
export function waveQueries(mood: Exclude<MoodKey, 'auto'>, taste: Taste, turn = 0, mode: WaveMode = 'mix'): string[] {
  const own = MOOD_QUERIES[mood]
  const genre = taste.topGenres[(turn + (mode === 'new' ? 1 : 0)) % Math.max(1, taste.topGenres.length)]
  const neighbour = genre ? GENRE_NEIGHBORS[genre][turn % GENRE_NEIGHBORS[genre].length] : undefined
  const neighbour2 = genre ? GENRE_NEIGHBORS[genre][(turn + 1) % GENRE_NEIGHBORS[genre].length] : undefined
  const artist = taste.topArtists[turn % Math.max(1, taste.topArtists.length)]
  const genreQuery = genre ? `${GENRE_EN[genre]} ${mood === 'focus' ? 'instrumental' : 'mix'}` : ''
  const branch = mode === 'new'
    ? [neighbour ? `${GENRE_EN[neighbour]} mix` : '', neighbour2 ? `${GENRE_EN[neighbour2]} discovery` : '']
    : [artist && genre ? `${artist} ${GENRE_EN[genre]}` : artist ?? '', genreQuery]
  const all = [branch[0], branch[1], own[turn % own.length], genreQuery, ...own]
  return [...new Set(all.filter(Boolean))].slice(0, 4)
}

type BuildOptions = { mood: Exclude<MoodKey, 'auto'>; mode: WaveMode; liked: string[]; history: string[]; turn: number; limit?: number }

/**
 * Rank the local pool plus fresh source rows into one wave. The score is intentionally a blend:
 * affinity gets the tree growing in the listener's direction, the hash keeps two visits from
 * looking identical, and the selection loop limits how many songs one artist or genre can take.
 */
export function buildWave(pool: Track[], taste: Taste, options: BuildOptions): Track[] {
  const { mood, mode, liked, history, turn } = options
  const limit = options.limit ?? 24
  const likedSet = new Set(liked)
  const recent = new Map(history.map((id, index) => [id, index]))
  const moodGenres = new Set(MOOD_GENRES[mood])
  const topGenres = new Set(taste.topGenres)
  const artistWeight = new Map(taste.artistWeights.map((entry) => [entry.name, entry.weight] as const))
  const genreWeight = new Map(taste.genreWeights.map((entry) => [entry.name, entry.weight] as const))
  const maxGenreWeight = Math.max(1, ...taste.genreWeights.map((entry) => entry.weight))
  const maxArtistWeight = Math.max(1, ...taste.artistWeights.map((entry) => entry.weight))
  const knownArtists = new Set(taste.artistWeights.map((entry) => entry.name))

  const scored = dedupeTracks(pool)
    .filter((track) => !isJunkTrack(track))
    // Hour-long DJ sets and radio shows are real releases, but they do not belong in a wave
    // of songs: they crowd out tracks and make the next button feel like a podcast player.
    .filter((track) => !track.duration || track.duration <= 15 * 60)
    .map((track) => {
      const artist = (track.mainArtist ?? track.artist).toLowerCase()
      const affinity = (artistWeight.get(artist) ?? 0) / maxArtistWeight
      const genreAffinity = (genreWeight.get(track.genre) ?? 0) / maxGenreWeight
      let score = hash(track.id + ':' + mood + ':' + turn) * 0.8
      if (moodGenres.has(track.genre as GenreKey)) score += 2.1
      if (topGenres.has(track.genre as GenreKey)) score += 0.9
      score += genreAffinity * 3.2
      score += affinity * (mode === 'new' ? 1.1 : mode === 'familiar' ? 3.4 : 2.4)
      if (mode === 'new' && !knownArtists.has(artist)) score += 1.2
      const recentRank = recent.get(track.id)
      if (recentRank !== undefined) score -= Math.max(0.5, 3 - recentRank * 0.24)
      if (likedSet.has(track.id)) score += mode === 'new' ? 0.15 : mode === 'familiar' ? 1.8 : 1.15
      if (mode === 'new') score += (track.monthlyListeners ?? 0) < 50000 ? 1.15 : -0.35
      if (track.previewUrl) score += 0.15
      if (track.duration > 90) score += 0.1
      return { track, score }
    })
    .sort((a, b) => b.score - a.score)

  const out: Track[] = []
  const overflow: Track[] = []
  const perArtist = new Map<string, number>()
  const perGenre = new Map<string, number>()
  const genreCap = Math.max(5, Math.ceil(limit / 3))
  for (const row of scored) {
    if (out.length >= limit) break
    const artist = (row.track.mainArtist ?? row.track.artist).toLowerCase()
    const artistCount = perArtist.get(artist) ?? 0
    const genreCount = perGenre.get(row.track.genre) ?? 0
    // The first few slots are the hero shelf: one song per artist keeps it from looking like an
    // album page, while the rest of the tree may return for a second track.
    const topArtistCap = out.length < Math.min(6, limit) ? 1 : 2
    if (artistCount >= topArtistCap || genreCount >= genreCap) {
      overflow.push(row.track)
      continue
    }
    perArtist.set(artist, artistCount + 1)
    perGenre.set(row.track.genre, genreCount + 1)
    out.push(row.track)
  }
  // A small library can be all one artist or genre. Do not return an empty tree just because the
  // diversity guard is strict: relax it only to fill the remaining slots.
  for (const track of overflow) {
    if (out.length >= limit) break
    if (out.some((item) => item.id === track.id)) continue
    out.push(track)
  }
  return out
}
