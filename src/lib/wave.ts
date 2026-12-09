import type { GenreKey } from '../data/genres'
import type { Track } from '../data/types'
import { dedupeTracks, isJunkTrack } from '../sources'
import { guessGenre, hasRealGenre } from '../sources/genre'

export type MoodKey = 'auto' | 'calm' | 'happy' | 'sad' | 'energy' | 'night' | 'focus'

// The wave is a personal radio, not a chart of every upload. Regional meme genres and
// long "Hindi phonk" style mixes were leaking into taste-driven branches because their
// tags said "indie"; filter them before they can earn a score.
const WAVE_MISFIT = /(?:^|[^a-z])(phonk|bollywood|desi|bhangra|punjabi|tamil|telugu|kollywood|tollywood|bhojpuri)(?:[^a-z]|$)/i
// "Indian Summer" is a real song title; only a regional language marker next to a mixtape or
// a music-collection word is the kind of upload that was leaking into the wave.
const WAVE_REGION = /(?:^|[^a-z])(hindi|indian)(?:[^a-z]|$)/i
const WAVE_MIX = /(?:^|[^a-z])(mix|remix|blend|phonk|songs?|music|collection)(?:[^a-z]|$)/i
// SoundCloud uploaders often post a 30-second teaser with a clean title; it plays like a broken
// song in a wave. Search may still return these, but a radio branch must not.
const WAVE_SNIPPET = /(?:snippet|teaser|preview|сниппет|отрывок|фрагмент)/i

function isWaveMisfit(track: Track): boolean {
  const text = [track.title, track.artist, track.album, track.genre].join(' ')
  if (WAVE_MISFIT.test(text)) return true
  if (WAVE_SNIPPET.test(text)) return true
  return WAVE_REGION.test(text) && WAVE_MIX.test(text)
}
export type WaveMode = 'mix' | 'familiar' | 'new'

/** One real signal that put a track in the wave, with the strength it contributed. */
export type WaveReason =
  | { kind: 'artist'; artist: string; strength: number }
  | { kind: 'genre'; genre: GenreKey; strength: number }
  | { kind: 'mood'; mood: Exclude<MoodKey, 'auto'>; strength: number }
  | { kind: 'liked'; strength: number }
  | { kind: 'new'; strength: number }
  | { kind: 'source'; source: Track['source']; strength: number }
  | { kind: 'taste'; strength: number }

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

// One fresh branch per neighbouring genre, borrowed from how a radio station plans a day: the
// seed stays, the edges move. Turning the wave is cheap because these are broad searches.
const DISCOVERY_QUERIES: Record<GenreKey, string[]> = {
  downtempo: ['downtempo mix', 'trip hop classics', 'chillout selection'],
  dreampop: ['dream pop mix', 'ethereal pop playlist', 'dreamy indie'],
  ambient: ['ambient mix', 'drone ambient', 'soundscape music'],
  lofi: ['lofi hip hop mix', 'chillhop playlist', 'study beats'],
  synthwave: ['synthwave mix', 'retrowave playlist', 'synthwave drive'],
  indie: ['indie mix', 'underrated indie bands', 'indie rock playlist'],
  hiphop: ['underground hip hop', 'boom bap mix', 'russian rap mix'],
  house: ['deep house mix', 'tech house selection', 'afro house'],
  shoegaze: ['shoegaze mix', 'shoegaze bands', 'noise pop playlist'],
  jazzhop: ['jazz hop mix', 'nu jazz playlist', 'jazzy hip hop'],
  breaks: ['breaks mix', 'big beat classics', 'breakbeat playlist'],
  dnb: ['liquid drum and bass', 'dnb mix', 'neurofunk selection'],
  techno: ['melodic techno mix', 'techno selection', 'acid techno'],
}

/** How many of the next tracks may already be familiar. One in ten, as asked for the wave. */
export const NOVELTY_RATIO = 0.1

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
  const discovery = neighbour ? DISCOVERY_QUERIES[neighbour][turn % DISCOVERY_QUERIES[neighbour].length] : ''
  const discovery2 = neighbour2 ? DISCOVERY_QUERIES[neighbour2][(turn + 1) % DISCOVERY_QUERIES[neighbour2].length] : ''
  const branch = mode === 'new'
    ? [discovery, discovery2]
    : [artist && genre ? `${artist} ${GENRE_EN[genre]}` : artist ?? '', genreQuery]
  const all = [branch[0], branch[1], own[turn % own.length], genreQuery, discovery, ...own]
  return [...new Set(all.filter(Boolean))].slice(0, 4)
}

type BuildOptions = {
  mood: Exclude<MoodKey, 'auto'>
  mode: WaveMode
  liked: string[]
  history: string[]
  turn: number
  limit?: number
  plays?: Record<string, number>
  /** Free text of the wave before this one, so pressing "again" finds different songs. */
  avoid?: string[]
  /** Rejected tracks and artists stay out of the wave until the listener restores them. */
  hidden?: string[]
  hiddenArtists?: string[]
}

type Scored = { track: Track; score: number; genre: GenreKey; familiar: boolean; confident: boolean }

/**
 * Rank the local pool plus fresh source rows into one wave.
 *
 * Three rules shape the result, in this order:
 * 1. Familiar songs are a seasoning, not the dish - at most one in ten (NOVELTY_RATIO).
 * 2. Rows that only exist as a 30 s preview never make the wave while something playable is
 *    available; they made the old wave feel random because the wrong song started playing.
 * 3. Everything else follows the taste: mood genres, the listener's genres, familiar artists.
 */
export function buildWave(pool: Track[], taste: Taste, options: BuildOptions): Track[] {
  const { mood, mode, liked, history, turn } = options
  const limit = options.limit ?? 24
  const plays = options.plays ?? {}
  const avoid = new Set(options.avoid ?? [])
  const hidden = new Set(options.hidden ?? [])
  const hiddenArtists = new Set((options.hiddenArtists ?? []).map((name) => name.trim().toLowerCase()))
  const likedSet = new Set(liked)
  const recent = new Map(history.map((id, index) => [id, index]))
  const moodGenres = new Set(MOOD_GENRES[mood])
  const topGenres = new Set(taste.topGenres)
  const artistWeight = new Map(taste.artistWeights.map((entry) => [entry.name, entry.weight] as const))
  const genreWeight = new Map(taste.genreWeights.map((entry) => [entry.name, entry.weight] as const))
  const maxGenreWeight = Math.max(1, ...taste.genreWeights.map((entry) => entry.weight))
  const maxArtistWeight = Math.max(1, ...taste.artistWeights.map((entry) => entry.weight))
  const knownArtists = new Set(taste.artistWeights.map((entry) => entry.name))
  // A track the listener already heard is familiar: it is in the history, it was played, or it
  // sits in the library with plays behind it. Liked but never played is still new to the ears.
  const familiar = new Set<string>(history)
  for (const [id, count] of Object.entries(plays)) if (count > 0) familiar.add(id)

  const scored: Scored[] = []
  for (const track of dedupeTracks(pool)) {
    if (isJunkTrack(track)) continue
    if (isWaveMisfit(track)) continue
    const artist = (track.mainArtist ?? track.artist).trim().toLowerCase()
    if (hidden.has(track.id) || hiddenArtists.has(artist)) continue
    // Hour-long DJ sets and radio shows are real releases, but they do not belong in a wave of
    // songs: they crowd out tracks and make the next button feel like a podcast player.
    if (track.duration > 15 * 60) continue
    const real = hasRealGenre(track)
    const guess = real ? { genre: track.genre as GenreKey, confident: true } : guessGenre(track)
    const genre = guess.genre
    const affinity = (artistWeight.get(artist) ?? 0) / maxArtistWeight
    const genreAffinity = (genreWeight.get(genre) ?? 0) / maxGenreWeight
    let score = hash(track.id + ':' + mood + ':' + turn) * 0.8
    if (moodGenres.has(genre)) score += 2.1
    if (topGenres.has(genre)) score += 0.9
    score += genreAffinity * 3.2
    if (!guess.confident) score -= 1.4
    score += affinity * (mode === 'new' ? 1.1 : mode === 'familiar' ? 3.4 : 2.4)
    if (mode === 'new' && !knownArtists.has(artist)) score += 1.2
    const recentRank = recent.get(track.id)
    if (recentRank !== undefined) score -= Math.max(0.5, 3 - recentRank * 0.24)
    if (likedSet.has(track.id)) score += mode === 'new' ? 0.15 : mode === 'familiar' ? 1.8 : 1.15
    if (mode === 'new') score += (track.monthlyListeners ?? 0) < 50000 ? 1.15 : -0.35
    // A familiar track must still be good to earn its rare slot: novelty gets a head start.
    if (!familiar.has(track.id)) score += mode === 'familiar' ? 0.6 : 1.6
    if (track.previewUrl) score += 0.15
    if (track.duration > 90) score += 0.1
    if (track.source === 'soundcloud') score += 1.2
    else if (track.source === 'youtube') score += 0.5
    if (avoid.has(track.id)) score -= 2.5
    scored.push({ track, score, genre, familiar: familiar.has(track.id), confident: guess.confident })
  }
  scored.sort((a, b) => b.score - a.score)

  const noveltyCap = Math.max(1, Math.floor(limit * NOVELTY_RATIO))
  const out: Track[] = []
  const overflow: Scored[] = []
  const perArtist = new Map<string, number>()
  const perGenre = new Map<string, number>()
  const genreCap = Math.max(5, Math.ceil(limit / 3))
  let familiarUsed = 0

  const fits = (row: Scored, artistStrict: boolean) => {
    const artist = (row.track.mainArtist ?? row.track.artist).toLowerCase()
    const artistCount = perArtist.get(artist) ?? 0
    const topArtistCap = out.length < Math.min(6, limit) ? 1 : 2
    if (artistStrict && artistCount >= topArtistCap) return false
    if ((perGenre.get(row.genre) ?? 0) >= genreCap) return false
    return true
  }
  const take = (row: Scored) => {
    const artist = (row.track.mainArtist ?? row.track.artist).toLowerCase()
    perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1)
    perGenre.set(row.genre, (perGenre.get(row.genre) ?? 0) + 1)
    if (row.familiar) familiarUsed += 1
    out.push(row.track)
  }

  // Pass one: fresh songs only, under the usual artist and genre caps.
  for (const row of scored) {
    if (out.length >= limit) break
    if (row.familiar) { overflow.push(row); continue }
    if (!fits(row, true)) { overflow.push(row); continue }
    take(row)
  }
  // Pass two: return a familiar track only into its own tenth of the queue. Songs the listener
  // has never heard always win, even when the library is small and everything is known.
  for (const row of scored) {
    if (out.length >= limit || familiarUsed >= noveltyCap) break
    if (!row.familiar || out.some((item) => item.id === row.track.id)) continue
    if (!fits(row, true)) continue
    take(row)
  }
  // Pass three: a library that is one artist or one genre must not leave the wave half empty.
  for (const row of overflow) {
    if (out.length >= limit) break
    if (row.familiar && familiarUsed >= noveltyCap) continue
    if (out.some((item) => item.id === row.track.id)) continue
    take(row)
  }
  return out
}


/**
 * Explain the hero with the same signals the ranking used. The old copy always named the
 * listener's all-time artist and genre, which is why a GONE.Fludd track could be described as
 * an indie branch from someone else. Recomputing the contributions keeps the explanation true
 * for the song that is actually on screen, and leaves it short enough to read at a glance.
 */
export function waveReasons(
  track: Track,
  taste: Taste,
  options: Pick<BuildOptions, 'mood' | 'mode' | 'liked'>,
): WaveReason[] {
  const artist = (track.mainArtist ?? track.artist).trim().toLowerCase()
  const maxArtistWeight = Math.max(1, ...taste.artistWeights.map((entry) => entry.weight))
  const maxGenreWeight = Math.max(1, ...taste.genreWeights.map((entry) => entry.weight))
  const artistWeight = new Map(taste.artistWeights.map((entry) => [entry.name, entry.weight] as const))
  const genreWeight = new Map(taste.genreWeights.map((entry) => [entry.name, entry.weight] as const))
  const artistAffinity = (artistWeight.get(artist) ?? 0) / maxArtistWeight
  const real = hasRealGenre(track)
  const guess = real ? { genre: track.genre as GenreKey, confident: true } : guessGenre(track)
  const genre = guess.genre
  const genreAffinity = (genreWeight.get(genre) ?? 0) / maxGenreWeight
  const knownArtist = taste.artistWeights.some((entry) => entry.name === artist)
  const reasons: WaveReason[] = []

  if (artistAffinity > 0.18) {
    reasons.push({ kind: 'artist', artist: track.mainArtist ?? track.artist, strength: artistAffinity * (options.mode === 'familiar' ? 3.4 : options.mode === 'new' ? 1.1 : 2.4) })
  }
  if (MOOD_GENRES[options.mood].includes(genre)) {
    reasons.push({ kind: 'mood', mood: options.mood, strength: 2.1 })
  }
  if (taste.topGenres.includes(genre) || (guess.confident && genreAffinity > 0.18)) {
    reasons.push({ kind: 'genre', genre, strength: 0.9 + genreAffinity * 3.2 })
  }
  if (options.liked.includes(track.id)) {
    reasons.push({ kind: 'liked', strength: 1.15 })
  }
  // Novelty is a real part of every branch, not just the "new" character: an artist absent
  // from the listener's library is new to them in any mode.
  if (!knownArtist) reasons.push({ kind: 'new', strength: options.mode === 'new' ? 1.2 : 1 })
  if (track.source !== 'leefy') {
    reasons.push({ kind: 'source', source: track.source, strength: 0.15 })
  }
  // No stronger signal is not a reason to invent one: a ranked song still matches the taste it
  // was ranked by, and saying exactly that is more honest than claiming it came from history.
  if (reasons.length === 0) reasons.push({ kind: 'taste', strength: 0.1 })
  return reasons.sort((left, right) => right.strength - left.strength).slice(0, 3)
}
