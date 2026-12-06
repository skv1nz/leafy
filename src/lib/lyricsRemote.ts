import type { LyricLine } from '../data/types'
import { httpJson, httpText } from './net'

export type LyricsSource = 'lrclib' | 'lyricsovh' | 'genius' | 'lyrist' | 'textyl'
export type LyricsResult = { lines: LyricLine[]; source: LyricsSource; synced: boolean }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const STORE_KEY = 'leefy.lyrics.v1'
const STORE_LIMIT = 64

type LrclibItem = {
  trackName?: string
  artistName?: string
  duration?: number
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

type GeniusHit = {
  result?: {
    url?: string
    title?: string
    primary_artist?: { name?: string }
  }
}

const memory = new Map<string, LyricsResult | null>()
let store: Record<string, LyricsResult> | null = null

function loadStore(): Record<string, LyricsResult> {
  if (store) return store
  try {
    const raw = localStorage.getItem(STORE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    store = parsed && typeof parsed === 'object' ? (parsed as Record<string, LyricsResult>) : {}
  } catch {
    store = {}
  }
  return store
}

function saveStore(key: string, result: LyricsResult): void {
  try {
    const data = loadStore()
    data[key] = result
    const keys = Object.keys(data)
    if (keys.length > STORE_LIMIT) {
      for (const stale of keys.slice(0, keys.length - STORE_LIMIT)) delete data[stale]
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(data))
  } catch { /* storage full: the memory cache still serves this session */ }
}
function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&')
}

function tidyLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => decodeEntities(line).replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^\[.{0,40}\]$/.test(line))
    .filter((line) => !/^paroles de la chanson/i.test(line))
    .filter((line) => !/^(embed|read more|you might also like)$/i.test(line))
}

export function parseLrc(text: string): LyricLine[] {
  const lines: LyricLine[] = []
 // LRCLIB files may carry a global shift in milliseconds; ignoring it put every line
 // uniformly early or late. The tag applies to all timestamps in the file.
 const offsetMs = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(text)?.[1] ?? 0) || 0
  for (const raw of text.split('\n')) {
    const stamps = raw.match(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)
    if (!stamps) continue
    const body = raw.replace(/\[[^\]]*\]/g, '').trim()
    if (!body) continue
    for (const stamp of stamps) {
      const match = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/.exec(stamp)
      if (!match) continue
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      const fraction = match[3] ? Number(`0.${match[3]}`) : 0
      const time = Math.max(0, minutes * 60 + seconds + fraction + offsetMs / 1000)
 lines.push({ time: Number(time.toFixed(2)), text: decodeEntities(body) })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

export function linesFromText(text: string, duration: number): LyricLine[] {
  const rows = tidyLines(text).slice(0, 120)
  if (rows.length === 0) return []
  const start = 5
  const total = Math.max(20, duration || 200)
  const usable = Math.max(rows.length * 2.2, total - start - 8)
  const step = usable / rows.length
  return rows.map((line, index) => ({ time: Number((start + index * step).toFixed(2)), text: line }))
}
function words(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

/** Word overlap, not edit distance: "Awful Things" must still match "Awful Things (feat. Lil Tracy)". */
function overlap(a: string, b: string): number {
  const left = new Set(words(a))
  const right = new Set(words(b))
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared += 1
  return shared / Math.min(left.size, right.size)
}

function titleCandidates(title: string, artist: string): Array<{ title: string; artist: string }> {
  const clean = title.replace(/\s*\([^)]*\)/g, ' ').replace(/\s*\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()
  const list: Array<{ title: string; artist: string }> = [{ title: clean, artist }]
  const split = clean.split(/\s+[-вЂ“вЂ”]\s+/)
  if (split.length >= 2) {
    list.push({ title: split[0], artist })
    list.push({ title: split.slice(0, -1).join(' - '), artist: split[split.length - 1] })
    list.push({ title: split[split.length - 1], artist: split.slice(0, -1).join(' ') })
  }
  const seen = new Set<string>()
  return list.filter((item) => {
    const key = `${item.artist}::${item.title}`.toLowerCase()
    if (!item.title || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function durationScore(candidate: number | undefined, duration: number): number {
  if (!candidate || !duration) return 0.6
  const delta = Math.abs(candidate - duration)
  return delta <= 8 ? 1 : delta <= 20 ? 0.7 : delta <= 45 ? 0.4 : 0
}

async function fromLrclib(title: string, artist: string, duration: number): Promise<LyricsResult | null> {
  const url = `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
  const items = await httpJson<LrclibItem[]>({ url })
  if (!Array.isArray(items) || items.length === 0) return null
  const scored = items
    .filter((item) => !item.instrumental && (item.syncedLyrics || item.plainLyrics))
    .map((item) => ({
      item,
      title: overlap(item.trackName ?? '', title),
      artist: overlap(item.artistName ?? '', artist),
      duration: durationScore(item.duration, duration),
    }))
    .filter((entry) => entry.title >= 0.7 && entry.artist >= 0.5)
    .map((entry) => ({ ...entry, score: entry.title * 0.55 + entry.artist * 0.3 + entry.duration * 0.15 }))
    .sort((a, b) => b.score - a.score)
  for (const entry of scored.slice(0, 2)) {
    if (entry.item.syncedLyrics) {
      const lines = parseLrc(entry.item.syncedLyrics)
      if (lines.length >= 4) return { lines, source: 'lrclib', synced: true }
    }
    if (entry.item.plainLyrics) {
      const lines = linesFromText(entry.item.plainLyrics, entry.item.duration ?? duration)
      if (lines.length >= 4) return { lines, source: 'lrclib', synced: false }
    }
  }
  return null
}
/** Genius nests markup inside the lyrics container, so the block is cut by tag balance. */
function extractGeniusBlocks(html: string): string[] {
  const blocks: string[] = []
  const marker = /<div[^>]*data-lyrics-container="true"[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = marker.exec(html))) {
    const start = match.index + match[0].length
    const tags = /<\/?div\b[^>]*>/gi
    tags.lastIndex = start
    let depth = 1
    let tag: RegExpExecArray | null
    while ((tag = tags.exec(html))) {
      if (tag[0].startsWith('</')) {
        depth -= 1
        if (depth === 0) {
          blocks.push(html.slice(start, tag.index))
          break
        }
      } else {
        depth += 1
      }
    }
  }
  return blocks
}

function parseGenius(html: string): string[] {
  const blocks = extractGeniusBlocks(html)
  if (blocks.length === 0) return []
  const withBreaks = blocks.join('\n')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|blockquote|h[1-6])>/gi, '\n')
  return tidyLines(withBreaks.replace(/<[^>]+>/g, ''))
}

// Genius sits behind a bot wall on some networks: one 403 is enough to know it is unreachable
// here, and repeating it for every track would only slow the other providers down.
let geniusBlocked = false

async function fromGenius(title: string, artist: string, duration: number): Promise<LyricsResult | null> {
  if (geniusBlocked) return null
  let search: { response?: { hits?: GeniusHit[] } }
  try {
    search = await httpJson<{ response?: { hits?: GeniusHit[] } }>({
      url: `https://genius.com/api/search/song?per_page=8&q=${encodeURIComponent(artist + ' ' + title)}`,
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    })
  } catch (error) {
    if (/403|429/.test(String(error))) geniusBlocked = true
    return null
  }
  const hits = (search.response?.hits ?? [])
    .map((hit) => hit.result)
    .filter((hit): hit is NonNullable<GeniusHit['result']> => Boolean(hit?.url))
    .map((hit) => ({
      hit,
      score: overlap(hit.title ?? '', title) * 0.7 + overlap(hit.primary_artist?.name ?? '', artist) * 0.3,
    }))
    .filter((entry) => overlap(entry.hit.title ?? '', title) >= 0.7)
    .sort((x, y) => y.score - x.score)
  for (const entry of hits.slice(0, 2)) {
    let html = ''
    try {
      html = await httpText({ url: entry.hit.url as string, headers: { 'User-Agent': UA } })
    } catch (error) {
      if (/403|429/.test(String(error))) geniusBlocked = true
      return null
    }
    const rows = parseGenius(html)
    if (rows.length >= 6 && rows.join(' ').length > 180) {
      const lines = linesFromText(rows.join('\n'), duration)
      if (lines.length >= 6) return { lines, source: 'genius', synced: false }
    }
  }
  return null
}
async function fromLyricsOvh(title: string, artist: string, duration: number): Promise<LyricsResult | null> {
  const payload = await httpJson<{ lyrics?: string }>({
    url: 'https://api.lyrics.ovh/v1/' + encodeURIComponent(artist) + '/' + encodeURIComponent(title),
  })
  const lines = linesFromText(payload.lyrics ?? '', duration)
  return lines.length >= 6 ? { lines, source: 'lyricsovh', synced: false } : null
}

async function fromTextyl(title: string, artist: string, duration: number): Promise<LyricsResult | null> {
  const rows = await httpJson<Array<{ seconds?: number; lyrics?: string }>>({
    url: 'https://api.textyl.co/api/lyrics?q=' + encodeURIComponent(artist + ' ' + title),
  })
  if (!Array.isArray(rows)) return null
  const lines = rows
    .filter((row) => (row.lyrics ?? '').trim().length > 0)
    .map((row) => ({ time: Number(row.seconds ?? 0), text: (row.lyrics ?? '').trim() }))
    .filter((line) => Number.isFinite(line.time))
  return lines.length >= 6 ? { lines, source: 'textyl', synced: true } : null
}

async function fromLyrist(title: string, artist: string, duration: number): Promise<LyricsResult | null> {
  const payload = await httpJson<{ lyrics?: string }>({
    url: 'https://lyrist.vercel.app/api/' + encodeURIComponent(title) + '/' + encodeURIComponent(artist),
  })
  const lines = linesFromText(payload.lyrics ?? '', duration)
  return lines.length >= 6 ? { lines, source: 'lyrist', synced: false } : null
}

export function geniusSearchUrl(artist: string, title: string): string {
  return 'https://genius.com/search?q=' + encodeURIComponent((artist + ' ' + title).trim())
}

type Provider = (title: string, artist: string, duration: number) => Promise<LyricsResult | null>

/** Synced first (LRCLIB), then the big lyric sites: Genius, lyrics.ovh, Lyrist. */
const PROVIDERS: Provider[] = [fromLrclib, fromGenius, fromLyricsOvh, fromTextyl, fromLyrist]

function cacheKey(artist: string, title: string): string {
  return (artist + '::' + title).toLowerCase().replace(/\s+/g, ' ').trim()
}

// Some providers (Textyl in particular) return verses out of order. activeLineIndex searches by
// timestamp, so an unsorted list silently leaves the lyrics without a highlight. Normalize once
// before the result reaches either cache; old cached entries are repaired on read as well.
function chronological(result: LyricsResult): LyricsResult {
  for (let index = 1; index < result.lines.length; index += 1) {
    if (result.lines[index].time < result.lines[index - 1].time) {
      return { ...result, lines: [...result.lines].sort((a, b) => a.time - b.time) }
    }
  }
  return result
}

export async function fetchLyrics(artist: string, title: string, duration = 0): Promise<LyricsResult | null> {
  const key = cacheKey(artist, title)
  if (memory.has(key)) return memory.get(key) ?? null
  const stored = loadStore()[key]
  if (stored && stored.lines.length > 0) {
    const normalized = chronological(stored)
    if (normalized !== stored) saveStore(key, normalized)
    memory.set(key, normalized)
    return normalized
  }

  const candidates = titleCandidates(title, artist)
  for (const provider of PROVIDERS) {
    for (const candidate of candidates.slice(0, 2)) {
      try {
        const result = await provider(candidate.title, candidate.artist, duration)
        if (result) {
          const normalized = chronological(result)
          memory.set(key, normalized)
          saveStore(key, normalized)
          return normalized
        }
      } catch { /* next provider */ }
    }
  }
  memory.set(key, null)
  return null
}
