import { CATALOG } from './catalog'
import { coverKey, normalizeTitle, realAlbumName, sameSong } from './artistCatalog'
import { platformBreakdown } from './stats'
import type { SourceId, Track } from './types'

export type ArtistAlbum = {
  /** Stable key: one release cannot be split into two rows by a stray capital letter. */
  id: string
  name: string
  tracks: Track[]
  year: number
  released?: string
}

/** Same image at a different size is the same cover: strip the platform suffix before comparing. */
export function artworkKey(track: Track): string {
  return coverKey(track.artworkUrl)
}

/**
 * Every track belongs to exactly one row: the release it was published in. When a platform names
 * the release, that name is the row; when it does not (SoundCloud uploads, "Single" placeholders),
 * the track itself is a single and its own title is the honest name. Nothing is grouped by cover
 * here any more, so a song can never show up in two albums at once.
 */
export function albumIdentity(track: Track): { key: string; name: string } {
  const named = realAlbumName(track)
  if (named) return { key: 'a:' + (normalizeTitle(named) || track.id), name: named }
  const fallback = (track.title ?? '').trim() || track.id
  return { key: 's:' + fallback.toLowerCase().replace(/\s+/g, ' '), name: fallback }
}

export type ArtistProfile = {
  name: string
  tracks: Track[]
  albums: ArtistAlbum[]
  listeners: number
  platforms: Array<{ id: SourceId; value: number }>
  sources: SourceId[]
}

/**
 * Leafy has no real audience yet, so this number is invented. It is stable per artist and
 * scaled to the real reach the platforms report, so the same page never shows a different
 * figure on every visit.
 */
export function leafyListeners(name: string, base = 0): number {
  let hash = 2166136261
  const text = name.trim().toLowerCase()
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  const spread = hash >>> 0
  const seed = base > 0 ? base : 4000 + (spread % 26000)
  const heat = 0.55 + ((spread >>> 8) % 100) / 100
  return Math.max(1, Math.round(seed * heat))
}

export function artistKey(name: string): string {
  return name.trim().toLowerCase()
}

export function dedupeTracks(list: Track[]): Track[] {
  const seen = new Set<string>()
  const out: Track[] = []
  for (const track of list) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    out.push(track)
  }
  return out
}

/** The catalogue plus everything the app has seen from a source, without duplicates. */
export function knownTracks(extra: Track[]): Track[] {
  return dedupeTracks([...CATALOG, ...extra])
}

/* A feature never carries the guest's name alone: "VILLIAN & madk1d", "madk1d, 9mice".
 * Only a whole credit part counts, so "madk1d" never matches "madk1ds" or a title. */
function creditNames(artist: string, key: string): boolean {
 return artist
 .split(/[,&/]|\s+(?:x|vs\.?|feat\.?|ft\.?|with)\s+/i)
 .some((part) => artistKey(part) === key)
}

export function buildArtist(name: string, pool: Track[]): ArtistProfile {
  const key = artistKey(name)
  const tracks = pool
    .filter((track) => artistKey(track.artist) === key || creditNames(track.artist, key))
    .sort((a, b) => b.year - a.year || b.monthlyListeners - a.monthlyListeners)

  const albums: ArtistAlbum[] = []
  const byAlbum = new Map<string, ArtistAlbum>()
  for (const track of tracks) {
    const identity = albumIdentity(track)
    const existing = byAlbum.get(identity.key)
    if (existing) {
      // The same take can still arrive twice (a re-upload, a deluxe edition); one row, one entry.
      if (existing.tracks.some((item) => sameSong(item, track))) continue
      existing.tracks.push(track)
      existing.year = Math.max(existing.year, track.year)
      if (track.releaseDate && (!existing.released || track.releaseDate < existing.released)) {
        existing.released = track.releaseDate
      }
      continue
    }
    const album: ArtistAlbum = {
      id: identity.key,
      name: identity.name,
      tracks: [track],
      year: track.year,
      released: track.releaseDate,
    }
    byAlbum.set(identity.key, album)
    albums.push(album)
  }

  // Two rows must never carry the same album name: a self-titled track of a real album and the
  // album itself would otherwise show up as "sexyswag" twice.
  const byName = new Map<string, ArtistAlbum>()
  const distinct: ArtistAlbum[] = []
  for (const album of albums) {
    const nameKey = normalizeTitle(album.name) || album.id
    const target = byName.get(nameKey)
    if (!target) {
      byName.set(nameKey, album)
      distinct.push(album)
      continue
    }
    for (const track of album.tracks) {
      if (!target.tracks.some((item) => item.id === track.id)) target.tracks.push(track)
    }
    target.year = Math.max(target.year, album.year)
    if (album.released && (!target.released || album.released < target.released)) target.released = album.released
  }

  const platforms = new Map<SourceId, number>()
  let listeners = 0
  for (const track of tracks) {
    listeners += track.monthlyListeners
    for (const entry of platformBreakdown(track)) {
      platforms.set(entry.id, (platforms.get(entry.id) ?? 0) + entry.value)
    }
  }

  // The page is for the artist that was asked for: a collaboration credit on the newest
  // upload ("madk1d, VILLIAN") must not rename the whole profile.
  const canonical = tracks.find((track) => artistKey(track.mainArtist ?? track.artist) === key)?.mainArtist
  return {
    name: canonical?.trim() || name,
    tracks,
    albums: distinct.sort((a, b) => b.year - a.year || b.tracks.length - a.tracks.length || a.name.localeCompare(b.name)),
    listeners,
    platforms: [...platforms.entries()]
      .map(([id, value]) => ({ id, value }))
      .sort((a, b) => b.value - a.value),
    sources: [...new Set(tracks.map((track) => track.source))],
  }
}

/** Artists that show up among the tracks the app knows, newest activity first. */
export function artistNames(pool: Track[]): string[] {
  const map = new Map<string, { name: string; year: number }>()
  for (const track of pool) {
    // SoundCloud names the uploader separately from the guest verse; the uploader is the artist
    // who can own a profile.
    const name = track.mainArtist?.trim() || track.artist
    const key = artistKey(name)
    const existing = map.get(key)
    if (!existing || existing.year < track.year) map.set(key, { name, year: track.year })
  }
  return [...map.values()].sort((a, b) => b.year - a.year).map((entry) => entry.name)
}
