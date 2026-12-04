import type { SourceId, Track } from '../data/types'

type CreditTrack = Pick<Track, 'id' | 'title' | 'artist'> & { source?: SourceId; mainArtist?: string }

/**
 * "feat.", "ft.", "with", and the Russian equivalents. The capture stops at a closing bracket or
 * a production/version suffix, so "Song (feat. X) [Remastered]" yields just "X".
 */
const EXPLICIT_CREDIT =
  /(?:^|[\s([{\-–—])(?:feat(?:uring)?|ft|при\s+уч(?:астии)?|при\s+участии|с\s+участием)[\s.:]*([^)\]}\n]+)/gi

/** "Song (with X)" is a credit; "walking with you" in a title is not, so brackets are required. */
const WITH_CREDIT = /[([{]\s*(?:with|w\/)\s+([^)\]}\n]+)[)\]}]/gi

const cache = new WeakMap<object, string[]>()

function nameKey(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Trim the parts that belong to the title, not to the guest's name. */
function cleanCredit(raw: string): string {
  const value = raw
    .replace(/\s+(?:[-–—]\s+|\(|\[|\{).*$/, '')
    .replace(/\s+(?:prod(?:uced)?|mixed|mastered|remixed?)\b.*$/i, '')
    .replace(/^[\s'"«»“”.,;:—–-]+|[\s'"«»“”.,;:—–-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!value || value.length > 80) return ''
  if (/^(?:prod|remix|live|version|edit|official|audio|video|music)\b/i.test(value)) return ''
  return value
}

function splitCredits(raw: string): string[] {
  // Commas and conjunctions separate guests; an ampersand usually keeps a duo or a joint
  // credit together ("A & B"), so it is never a split point.
  return raw.split(/\s*[,;]\s*|\s+(?:and|и)\s+/i).map(cleanCredit).filter(Boolean)
}

function knownArtistKeys(artist: string): Set<string> {
  const keys = new Set<string>()
  for (const part of artist.split(/\s*(?:,|&|\+| feat\.? | ft\.? | featuring | при уч\.? | при участии | с участием )\s*/i)) {
    const key = nameKey(part)
    if (key) keys.add(key)
  }
  return keys
}

/**
 * Guests credited in a track title. The result is cached per track object because rows, the
 * player bar and the queue all ask for the same title while scrolling.
 */
export function featuredArtists(track: CreditTrack | null | undefined): string[] {
  if (!track?.title) return []
  const cached = cache.get(track)
  if (cached) return cached

  const found: string[] = []
  const seen = new Set<string>()
  const known = knownArtistKeys(track.artist)

  const push = (credit: string) => {
    // A credit borrows its neighbours' ordering, so a mixed-script guest reads as one line.
    const value = credit.normalize('NFC')
    const key = nameKey(value)
    if (!key || seen.has(key)) return
    const parts = value.split(/\s*(?:&|,|\band\b|\bи\b)\s*/).filter(Boolean)
    // Never repeat a name that is already visible in the artist field.
    if (known.has(key) || (parts.length > 1 && parts.every((part) => known.has(nameKey(part))))) return
    seen.add(key)
    found.push(value)
  }

  for (const match of track.title.matchAll(new RegExp(EXPLICIT_CREDIT.source, 'gi'))) {
    for (const credit of splitCredits(match[1])) push(credit)
  }
  for (const match of track.title.matchAll(new RegExp(WITH_CREDIT.source, 'gi'))) {
    for (const credit of splitCredits(match[1])) push(credit)
  }

  const list = found.slice(0, 4)
  cache.set(track, list)
  return list
}

/**
 * The artist a profile click should open. Spotify and Yandex join all artists with commas;
 * iTunes and SoundCloud sometimes append "feat. X" to the same field.
 */
export function primaryArtist(track: Pick<Track, 'artist' | 'source' | 'mainArtist'>): string {
 const explicit = track.mainArtist?.trim()
 if (explicit) return explicit
  const raw = track.artist.trim()
  if (!raw) return raw
  if (track.source === 'spotify' || track.source === 'yandex') {
    return raw.split(',')[0].trim() || raw
  }
  return raw.replace(/\s+(?:feat(?:uring)?|ft)\.?\s+.*$/i, '').trim() || raw
}
