import type { Credentials } from '../state/store'
import type { Track } from '../data/types'
import { soundcloudSource } from './soundcloud'
import { youtubeSource } from './youtube'
import { spotifySource } from './spotify'
import { yandexSource } from './yandex'
import type { SourceAdapter, SourceSearchResult } from './types'

// YouTube Music carries full-length audio, so it sits ahead of the keyed platforms. iTunes is not
// here at all: it only returns 30-second previews, and those must never reach a queue.
export const ADAPTERS: SourceAdapter[] = [soundcloudSource, youtubeSource, spotifySource, yandexSource]

export const ADAPTER_BY_ID = Object.fromEntries(ADAPTERS.map((adapter) => [adapter.id, adapter])) as Record<string, SourceAdapter>

export const ALL_SOURCE_IDS = ADAPTERS.map((adapter) => adapter.id)

// Source chunks resolve in whatever order their networks answer. Sorting by adapter order first
// keeps results stable from one search to the next and lets SoundCloud win a close duplicate.
const SOURCE_RANK = new Map(ADAPTERS.map((adapter, index) => [adapter.id, index]))
function inSourceOrder(tracks: Track[]): Track[] {
 return tracks
 .map((track, index) => ({ track, index }))
 .sort((a, b) => (SOURCE_RANK.get(a.track.source) ?? 99) - (SOURCE_RANK.get(b.track.source) ?? 99) || a.index - b.index)
 .map((item) => item.track)
}

/** Cross-source duplicates (same title + artist from different platforms). */
export function dedupeTracks(tracks: Track[]): Track[] {
 const seen = new Set<string>()
 // The same recording is often uploaded under two names: a cover artist, a label page, a
 // re-upload with the uploader in the artist field. Title plus a close duration catches those
 // without dropping a genuinely different song that merely shares a short title.
 const seenTitles = new Map<string, Track[]>()
 const out: Track[] = []
 for (const track of tracks) {
 const key = recordingKey(track)
 if (seen.has(key)) continue
 const title = dedupeTitle(track.title)
 const twins = seenTitles.get(title)
 const duplicate = twins?.some((other) => {
 const left = Number(other.duration) || 0
 const right = Number(track.duration) || 0
 if (left <= 0 || right <= 0) return false
 const sameArtist = normalize(other.mainArtist ?? other.artist) === normalize(track.mainArtist ?? track.artist)
 const tolerance = sameArtist
 ? Math.max(5, Math.round(Math.min(left, right) * 0.15))
 : Math.max(8, Math.round(Math.min(left, right) * 0.4))
 return Math.abs(left - right) <= tolerance
 })
 if (duplicate) continue
 seen.add(key)
 const bucket = twins ?? []
 bucket.push(track)
 seenTitles.set(title, bucket)
 out.push(track)
 }
 return out
}

/** Case-, accent- and punctuation-insensitive key for the same recording on two platforms. */
function normalize(value: string): string {
 return value
 .normalize('NFKD')
 .replace(/[\u0300-\u036f]/g, '')
 .toLowerCase()
 .replace(/\((?:feat|ft|with|prod)[^)]*\)/gi, ' ')
 .replace(/\[(?:feat|ft|with|prod)[^\]]*\]/gi, ' ')
 .replace(/\b(?:remaster(?:ed)?|radio edit|album version|single version|official audio|official video|lyrics?)\b/gi, ' ')
 .replace(/[^\p{L}\p{N}]+/gu, ' ')
 .trim()
}

function recordingKey(track: Track): string {
 return normalize(track.title) + '::' + normalize(track.mainArtist ?? track.artist)
}

// SoundCloud uploads habitually put "Artist - Title" in the title. Comparing the title without
// that prefix lets the same recording found through two uploaders collapse into one row.
function dedupeTitle(title: string): string {
 // SoundCloud rips often keep a track number in front: "01 Группа крови" is the same song.
 // A bare title like "99 Problems" is not a listing number, so two words are required.
 const numbered = title.replace(/^\s*\d{1,3}\s*[.)\-–—:]?\s+/, '').trim()
 const sourceTitle = numbered.split(/\s+/).length >= 2 ? numbered : title
 const parts = sourceTitle.split(/\s+[-–—|]\s+/)
 const tail = parts.length > 1 ? parts[parts.length - 1] : sourceTitle
 return normalize(tail) || normalize(sourceTitle)
}

const JUNK = /(?:karaoke|караоке|nightcore|slowed|reverb|speed\s*up|sped\s*up|8d\s*audio|1\s*hour|one\s*hour|full\s*album|reaction|tribute|made\s*famous|in\s*the\s*style\s*of|originally\s*performed|ai[\s-]*generated|generated\s*(?:by|with)\s*ai|\(ai\)|stock\s*music|royalty[\s-]*free|no\s*copyright|background\s*music|music\s*for\s*video|type\s*beat|soundify|sleep\s*music|study\s*music|white\s*noise|8\s*hours|10\s*hours)/i

/** Karaoke, nightcore and hour-long uploads are noise unless the query asks for them. */
export function isJunkTrack(track: Track, query = ''): boolean {
 const wanted = /(?:instrumental|минус|cover|кавер|karaoke|караоке|slowed|nightcore)/i.test(query)
 const text = track.title + ' ' + track.artist
 if (!wanted && JUNK.test(text)) return true
 if (!wanted && /\b(?:instrumental|instrumental version|минус)\b/i.test(track.title)) return true
 return false
}
function eligible(adapter: SourceAdapter, credentials: Credentials): boolean {
  return !adapter.needsKey || Boolean(credentials[adapter.id as keyof Credentials])
}

/** One adapter's answer, or nothing at all once the deadline has passed. */
type Timed<T> = { ok: true; value: T } | { ok: false; error: string } | { slow: true }

async function boundedSearch(
  query: string,
  credentials: Credentials,
  running: SourceAdapter[],
  budgetMs: number,
): Promise<SourceSearchResult> {
  const status: SourceSearchResult['status'] = {}
  const errors: SourceSearchResult['errors'] = []
  const cursors: Record<string, string | number> = {}
  const chunks: Track[][] = []
  const attempts = running.map((adapter): Promise<{ adapter: SourceAdapter; outcome: Timed<Track[]> }> => {
    if (!eligible(adapter, credentials)) {
      status[adapter.id] = 'skipped'
      return Promise.resolve({ adapter, outcome: { ok: true, value: [] } })
    }
    const answer = adapter.search(query, credentials).then(
      (value): Timed<Track[]> => ({ ok: true, value }),
      (error): Timed<Track[]> => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    )
    const late: Timed<Track[]> = { slow: true }
    const deadline = new Promise<Timed<Track[]>>((resolve) => setTimeout(() => resolve(late), budgetMs))
    return Promise.race([answer, deadline]).then((outcome) => ({ adapter, outcome }))
  })
  // Sources still loading are reported as "slow": their rows arrive with a later batch, never here.
  // The promise they still hold keeps running, so nothing is cancelled or wasted.
  const settled = await Promise.all(attempts)
  for (const { adapter, outcome } of settled) {
    if ('slow' in outcome) {
      status[adapter.id] = 'slow'
      if (adapter.more) cursors[adapter.id] = 'next'
      continue
    }
    if (outcome.ok) {
      status[adapter.id] = 'ok'
      chunks.push(outcome.value)
      if (adapter.more) cursors[adapter.id] = 'next'
    } else {
      status[adapter.id] = 'fail'
      errors.push({ source: adapter.id, message: outcome.error })
    }
  }
  return { tracks: dedupeTracks(inSourceOrder(chunks.flat())).filter((track) => !isJunkTrack(track, query)), status, errors, cursors }
}

/**
 * Search every enabled source at once. A source that answers after `budgetMs` no longer delays
 * the answer — the wave shows what is ready and the tree quietly grows later — while a source
 * that fails keeps failing fast, so playback fallbacks see every row that exists.
 */
export async function searchSources(
  query: string,
  credentials: Credentials,
  enabled: string[],
  budgetMs = 0,
): Promise<SourceSearchResult> {
  // The registry is read once: an adapter that is added later must not change this call's shape.
  const running = ADAPTERS.filter((adapter) => enabled.includes(adapter.id))
  if (budgetMs > 0) return boundedSearch(query, credentials, running, budgetMs)
  const status: SourceSearchResult['status'] = {}
  const errors: SourceSearchResult['errors'] = []
  const cursors: Record<string, string | number> = {}
  const chunks: Track[][] = []
  const tasks = running.map(async (adapter) => {
    if (!eligible(adapter, credentials)) {
      status[adapter.id] = 'skipped'
      return
    }
    try {
      const found = await adapter.search(query, credentials)
      status[adapter.id] = 'ok'
      chunks.push(found)
      if (adapter.more) cursors[adapter.id] = 'next'
    } catch (error) {
      status[adapter.id] = 'fail'
      errors.push({ source: adapter.id, message: error instanceof Error ? error.message : String(error) })
    }
  })
  await Promise.all(tasks)
  return { tracks: dedupeTracks(inSourceOrder(chunks.flat())).filter((track) => !isJunkTrack(track, query)), status, errors, cursors }
}

export type MoreSourcesResult = {
  tracks: Track[]
  cursors: Record<string, string | number>
  errors: Array<{ source: string; message: string }>
}

export async function moreSources(
  query: string,
  credentials: Credentials,
  cursors: Record<string, string | number>,
): Promise<MoreSourcesResult> {
  const nextCursors: Record<string, string | number> = {}
  const errors: MoreSourcesResult['errors'] = []
  const chunks: Track[][] = []
  const tasks = Object.entries(cursors).map(async ([id, cursor]) => {
    const adapter = ADAPTER_BY_ID[id]
    if (!adapter?.more || !eligible(adapter, credentials)) return
    try {
      const page = await adapter.more(query, credentials, cursor)
      chunks.push(page.tracks)
      if (page.next !== null && page.next !== undefined) nextCursors[id] = page.next
    } catch (error) {
      errors.push({ source: id, message: error instanceof Error ? error.message : String(error) })
      nextCursors[id] = cursor
    }
  })
  await Promise.all(tasks)
  return { tracks: dedupeTracks(inSourceOrder(chunks.flat())).filter((track) => !isJunkTrack(track, query)), cursors: nextCursors, errors }
}
