import type { Track } from '../data/types'

/**
 * The search page is a place the listener leaves and comes back to, and a restart should not
 * throw away the last lookup. The snapshot is deliberately plain data: results, cursors and the
 * two filters, without the draft inside the field (only a submitted query is worth restoring).
 */
export type SearchSnapshot = {
 query: string
 results: Track[]
 cursors: Record<string, string | number>
 errors: Array<{ source: string; message: string }>
 genre: string | null
 field: 'all' | 'title' | 'artist'
 officialOnly: boolean
 scroll: number
}

const KEY = 'leefy.search.v1'
const LIMIT = 90
let memory: SearchSnapshot | null | undefined
let timer = 0

function clean(value: unknown): SearchSnapshot | null {
 if (!value || typeof value !== 'object') return null
 const raw = value as Partial<SearchSnapshot>
 if (typeof raw.query !== 'string' || !raw.query.trim()) return null
 const results = Array.isArray(raw.results)
 ? raw.results.filter((track): track is Track => Boolean(track) && typeof track.id === 'string' && typeof track.title === 'string').slice(0, LIMIT)
 : []
 if (results.length === 0) return null
 const cursors = raw.cursors && typeof raw.cursors === 'object' ? raw.cursors : {}
 const errors = Array.isArray(raw.errors)
 ? raw.errors.filter((item) => item && typeof item.message === 'string').slice(0, 4)
 : []
 const field = raw.field === 'title' || raw.field === 'artist' ? raw.field : 'all'
 return {
 query: raw.query.slice(0, 180),
 results,
 cursors: cursors as Record<string, string | number>,
 errors: errors as Array<{ source: string; message: string }>,
 genre: typeof raw.genre === 'string' ? raw.genre : null,
 field,
 officialOnly: raw.officialOnly === true,
 scroll: Number.isFinite(raw.scroll) ? Math.max(0, Number(raw.scroll)) : 0,
 }
}

/** Synchronous so the first paint after a restart already has the previous query. */
export function readSearchSnapshot(): SearchSnapshot | null {
 if (memory !== undefined) return memory
 try {
 const raw = localStorage.getItem(KEY)
 memory = raw ? clean(JSON.parse(raw)) : null
 } catch {
 memory = null
 }
 return memory
}

export function writeSearchSnapshot(snapshot: SearchSnapshot): void {
 memory = clean(snapshot)
 window.clearTimeout(timer)
 timer = window.setTimeout(() => {
 try {
 if (memory) localStorage.setItem(KEY, JSON.stringify(memory))
 else localStorage.removeItem(KEY)
 } catch { /* storage is full or disabled: the session copy still works */ }
 }, 450)
}

export function clearSearchSnapshot(): void {
 memory = null
 try { localStorage.removeItem(KEY) } catch { /* ignored */ }
}
