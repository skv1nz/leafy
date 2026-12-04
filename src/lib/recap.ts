import type { Track } from '../data/types'

/** One qualified listen. Legacy rows carry the totals that existed before timed recaps. */
export type ListenEvent = {
  id: string
  trackId: string
  /** Epoch milliseconds when this listen began. */
  at: number
  /** Seconds actually heard. */
  seconds: number
  /** Plays represented by this row; legacy rows can stand for several. */
  count: number
  /** Seeded from the old plays counter, so it has no honest month or hour. */
  legacy?: boolean
}

export type RecapTrack = { track: Track; plays: number; seconds: number }
export type RecapArtist = { name: string; plays: number; seconds: number; track: Track; genres: string[] }
export type RecapGenre = { genre: string; plays: number }
export type RecapSource = { source: string; plays: number }
export type RecapPersonality = 'night' | 'explorer' | 'devoted' | 'omnivore' | 'steady' | 'quiet'

export type Recap = {
  year: number
  availableYears: number[]
  plays: number
  seconds: number
  minutes: number
  uniqueTracks: number
  uniqueArtists: number
  uniqueGenres: number
  listenDays: number
  longestStreak: number
  newTracks: number
  nightShare: number
  topTracks: RecapTrack[]
  topArtists: RecapArtist[]
  genres: RecapGenre[]
  sources: RecapSource[]
  months: number[]
  hours: number[]
  peakMonth: number
  peakHour: number
  topSource: string
  topGenre: string
  personality: RecapPersonality
  favoriteTrack: RecapTrack | null
  previousSeconds: number
}

const DAY = 86_400_000

function dayKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

function dayNumber(timestamp: number): number {
  const date = new Date(timestamp)
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY)
}

export function eventYear(event: ListenEvent): number {
  return new Date(event.at).getFullYear()
}

export function buildRecap(
  events: ListenEvent[],
  resolve: (id: string) => Track | undefined,
  listenSeconds: number,
  yearHint?: number,
): Recap {
  const years = [...new Set(events.map(eventYear))].sort((a, b) => b - a)
  const year = yearHint && years.includes(yearHint) ? yearHint : years[0] ?? new Date().getFullYear()
  const inYear = events.filter((event) => eventYear(event) === year)
  const active = inYear.filter((event) => !event.legacy)
  const before = events.filter((event) => event.at < new Date(year, 0, 1).getTime())

  let seconds = 0
  let plays = 0
  const trackMap = new Map<string, RecapTrack>()
  const artistMap = new Map<string, RecapArtist>()
  const genreMap = new Map<string, { genre: string; plays: number }>()
  const sourceMap = new Map<string, number>()
  const months = Array.from({ length: 12 }, () => 0)
  const hours = Array.from({ length: 24 }, () => 0)
  const days = new Set<string>()
  const dayNumbers = new Set<number>()
  let night = 0
  let activeCount = 0

  for (const event of inYear) {
    const count = Math.max(1, Math.round(event.count || 1))
    const heard = Math.max(0, Math.round(event.seconds || 0))
    const track = resolve(event.trackId)
    seconds += heard
    plays += count
    if (!track) continue
    const currentTrack = trackMap.get(track.id) ?? { track, plays: 0, seconds: 0 }
    currentTrack.plays += count
    currentTrack.seconds += heard
    trackMap.set(track.id, currentTrack)

    const name = (track.mainArtist || track.artist || '').trim()
    if (name) {
      const artistKey = name.toLowerCase()
      const currentArtist = artistMap.get(artistKey) ?? { name, plays: 0, seconds: 0, track, genres: [] }
      currentArtist.plays += count
      currentArtist.seconds += heard
      if (track.genre && !currentArtist.genres.includes(track.genre)) currentArtist.genres.push(track.genre)
      artistMap.set(artistKey, currentArtist)
    }
    if (track.genre) {
      // Tags come from different platforms as "pop", "Pop" and "POP"; one chart should show
      // the genre once, not three neighbouring rows.
      const rawGenre = track.genre.trim()
      const genreKey = rawGenre.toLowerCase()
      const currentGenre = genreMap.get(genreKey) ?? { genre: rawGenre, plays: 0 }
      currentGenre.plays += count
      genreMap.set(genreKey, currentGenre)
    }
    sourceMap.set(track.source, (sourceMap.get(track.source) ?? 0) + count)

    if (!event.legacy) {
      const date = new Date(event.at)
      months[date.getMonth()] += count
      hours[date.getHours()] += count
      days.add(dayKey(event.at))
      dayNumbers.add(dayNumber(event.at))
      activeCount += count
      if (date.getHours() >= 22 || date.getHours() < 5) night += count
    }
  }

  // Older saves counted plays but knew nothing about the clock. Their seconds are still real;
  // for a total we trust the live counter when the seeded rows did not add up to it.
  if (inYear.length === 0) seconds = 0
  if (seconds <= 0 && inYear.length > 0) seconds = Math.max(0, Math.round(listenSeconds))
  if (plays === 0 && inYear.length === 0 && listenSeconds > 0) seconds = Math.max(0, Math.round(listenSeconds))

  const topTracks = [...trackMap.values()].sort((a, b) => b.plays - a.plays || b.seconds - a.seconds).slice(0, 8)
  const topArtists = [...artistMap.values()].sort((a, b) => b.plays - a.plays || b.seconds - a.seconds).slice(0, 8)
  const genres = [...genreMap.values()]
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 6)
  const sources = [...sourceMap.entries()]
    .map(([source, value]) => ({ source, plays: value }))
    .sort((a, b) => b.plays - a.plays)

  const yearStart = new Date(year, 0, 1).getTime()
  const firstSeen = new Map<string, number>()
  for (const event of events) {
    // A migrated row only says "heard before detailed history existed", so it must not make its
    // track look like a discovery on January 1 of the current year.
    const when = event.legacy ? yearStart - 1 : event.at
    const previous = firstSeen.get(event.trackId)
    if (previous === undefined || when < previous) firstSeen.set(event.trackId, when)
  }
  const newTracks = activeCount > 0
    ? new Set(
      [...trackMap.keys()].filter((id) => {
        const first = firstSeen.get(id)
        return first !== undefined && first >= yearStart
      }),
    ).size
    : 0

  const sortedDays = [...dayNumbers].sort((a, b) => a - b)
  let longestStreak = 0
  let run = 0
  let previousDay = Number.NaN
  for (const day of sortedDays) {
    run = Number.isFinite(previousDay) && day === previousDay + 1 ? run + 1 : 1
    longestStreak = Math.max(longestStreak, run)
    previousDay = day
  }

  const peakMonth = months.reduce((best, value, index) => (value > months[best] ? index : best), 0)
  const peakHour = hours.reduce((best, value, index) => (value > hours[best] ? index : best), 0)
  const topSource = sources[0]?.source ?? ''
  const topGenre = genres[0]?.genre ?? ''
  const nightShare = activeCount > 0 ? night / activeCount : 0
  const favoriteTrack = topTracks[0] ?? null
  const previousSeconds = events
    .filter((event) => eventYear(event) === year - 1)
    .reduce((sum, event) => sum + Math.max(0, event.seconds || 0), 0)

  let personality: RecapPersonality = 'quiet'
  if (plays > 0) {
    const repeatShare = favoriteTrack ? favoriteTrack.plays / plays : 0
    if (nightShare >= 0.34) personality = 'night'
    else if (newTracks >= Math.max(12, plays * 0.45)) personality = 'explorer'
    else if (repeatShare >= 0.18) personality = 'devoted'
    else if (genres.length >= 4) personality = 'omnivore'
    else personality = 'steady'
  }

  return {
    year,
    availableYears: years,
    plays,
    seconds,
    minutes: Math.round(seconds / 60),
    uniqueTracks: trackMap.size,
    uniqueArtists: artistMap.size,
    uniqueGenres: genreMap.size,
    listenDays: days.size,
    longestStreak,
    newTracks,
    nightShare,
    topTracks,
    topArtists,
    genres,
    sources,
    months,
    hours,
    peakMonth,
    peakHour,
    topSource,
    topGenre,
    personality,
    favoriteTrack,
    previousSeconds,
  }
}
