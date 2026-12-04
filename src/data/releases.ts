import type { Track } from './types'
import { normalizeName, normalizeTitle } from './artistCatalog'

const DAY = 86_400_000

/**
 * Platforms report a real release date when they can. Without one, a track falls back to a stable
 * seeded date inside its release year — but never after today: a track that is already in the
 * library has already come out, so it belongs in "Для тебя", not in "Скоро".
 */
export function releaseDateOf(track: Track): Date {
  if (track.releaseDate) {
    const iso = /^\d{4}$/.test(track.releaseDate) ? track.releaseDate + '-01-15' : track.releaseDate
    const parsed = Date.parse(iso)
    if (!Number.isNaN(parsed)) return new Date(parsed)
  }
  const seed = track.seed || track.id
  let hash = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  const now = new Date()
  const currentYear = now.getFullYear()
  const year = track.year && track.year > 1900 ? track.year : currentYear
  const start = Date.UTC(year, 0, 2, 12)
  const end = year < currentYear
    ? Date.UTC(year, 11, 28, 12)
    : year > currentYear
      ? start
      : now.getTime() - DAY
  const span = Math.max(DAY, end - start)
  return new Date(start + (hash % span))
}

export type ReleaseEntry = { track: Track; date: Date }

/**
 * One song can arrive from several platforms, each with its own id and date. It is still one
 * release: the entry with a real platform date wins over a seeded one, and between two real
 * dates the earlier one wins — once any platform has shipped it, the song has come out.
 */
export function dedupeReleases(entries: ReleaseEntry[]): ReleaseEntry[] {
  const bySong = new Map<string, ReleaseEntry>()
  for (const entry of entries) {
    const key = normalizeTitle(entry.track.title) + '|' + normalizeName(entry.track.artist)
    const current = bySong.get(key)
    if (!current) {
      bySong.set(key, entry)
      continue
    }
    const real = Boolean(entry.track.releaseDate)
    const currentReal = Boolean(current.track.releaseDate)
    if (real !== currentReal ? real : entry.date.getTime() < current.date.getTime()) bySong.set(key, entry)
  }
  return [...bySong.values()]
}

/** Newest first, only the last `days` days — and never the same song twice. */
export function freshReleases(tracks: Track[], now = Date.now(), days = 30): ReleaseEntry[] {
  const from = now - days * DAY
  return dedupeReleases(tracks.map((track) => ({ track, date: releaseDateOf(track) })))
    .filter((entry) => {
      const time = entry.date.getTime()
      return time >= from && time <= now
    })
    .sort((a, b) => b.date.getTime() - a.date.getTime())
}

/** Announced for the next `days` days, soonest first. */
export function upcomingReleases(tracks: Track[], now = Date.now(), days = 30): ReleaseEntry[] {
  const to = now + days * DAY
  return dedupeReleases(tracks.map((track) => ({ track, date: releaseDateOf(track) })))
    .filter((entry) => {
      const time = entry.date.getTime()
      return time > now && time <= to
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime())
}

/** Both shelves from one pass, so a song can never sit on both at once. */
export function releaseBuckets(tracks: Track[], now = Date.now(), days = 30): { fresh: ReleaseEntry[]; upcoming: ReleaseEntry[] } {
  const unique = dedupeReleases(tracks.map((track) => ({ track, date: releaseDateOf(track) })))
  const from = now - days * DAY
  const to = now + days * DAY
  const fresh: ReleaseEntry[] = []
  const upcoming: ReleaseEntry[] = []
  for (const entry of unique) {
    const time = entry.date.getTime()
    if (time > now && time <= to) upcoming.push(entry)
    else if (time >= from && time <= now) fresh.push(entry)
  }
  fresh.sort((a, b) => b.date.getTime() - a.date.getTime())
  upcoming.sort((a, b) => a.date.getTime() - b.date.getTime())
  return { fresh, upcoming }
}

export function formatReleaseDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' }).format(date)
}