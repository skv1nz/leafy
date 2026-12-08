import type { Track } from '../data/types'

/**
 * Offline audio is stored next to the app's localStorage, in IndexedDB. A record keeps the
 * original compressed bytes (not decoded PCM): a five-minute MP3 is ~5 MB instead of ~50 MB,
 * it starts instantly from a blob URL, and it survives a full restart.
 */
// Legacy name kept so downloads made before the rename stay available.
const DB_NAME = 'leefy.offline.v1'
const STORE = 'tracks'
const VERSION = 2

export type OfflineRecord = {
  id: string
  track: Track
  blob: Blob
  bytes: number
  mime: string
  at: number
  /** Explicit downloads are never removed by the automatic cache limit. */
  pinned: boolean
  duration?: number
}

export type OfflineSummary = {
  count: number
  bytes: number
  pinnedCount: number
  pinnedBytes: number
}

type Known = { bytes: number; pinned: boolean; at: number; mime: string }

let dbPromise: Promise<IDBDatabase> | null = null
let primePromise: Promise<OfflineSummary> | null = null
const known = new Map<string, Known>()
const objectUrls = new Map<string, string>()
const listeners = new Set<(summary: OfflineSummary) => void>()
let summary: OfflineSummary = { count: 0, bytes: 0, pinnedCount: 0, pinnedBytes: 0 }

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const request = indexedDB.open(DB_NAME, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      // Version 1 could hold an HLS playlist saved as if it were audio; a clean store is cheaper
      // than trying to tell those records apart later.
      if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE)
      const store = db.createObjectStore(STORE, { keyPath: 'id' })
      store.createIndex('at', 'at')
      store.createIndex('pinned', 'pinned')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Cannot open offline cache'))
    request.onblocked = () => reject(new Error('Offline cache is blocked by another window'))
  }).catch((error) => {
    dbPromise = null
    throw error
  })
  dbPromise = pending
  return pending
}

function requestDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

function publish(): void {
  for (const listener of listeners) listener(summary)
}

async function refreshSummary(): Promise<OfflineSummary> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const done = txDone(tx)
  const store = tx.objectStore(STORE)
  const next: OfflineSummary = { count: 0, bytes: 0, pinnedCount: 0, pinnedBytes: 0 }
  const nextKnown = new Map<string, Known>()
  await new Promise<void>((resolve, reject) => {
    const request = store.openCursor()
    request.onerror = () => reject(request.error ?? new Error('Cannot read offline cache'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) { resolve(); return }
      const record = cursor.value as OfflineRecord
      const bytes = Number(record.bytes) || record.blob?.size || 0
      next.count += 1
      next.bytes += bytes
      if (record.pinned) { next.pinnedCount += 1; next.pinnedBytes += bytes }
      nextKnown.set(record.id, { bytes, pinned: Boolean(record.pinned), at: Number(record.at) || 0, mime: record.mime || '' })
      cursor.continue()
    }
  })
  await done
  known.clear()
  for (const [id, value] of nextKnown) known.set(id, value)
  summary = next
  publish()
  return next
}

/** Loads the cache index once, then keeps it in memory for instant "is it offline?" checks. */
export function primeOfflineCache(): Promise<OfflineSummary> {
  if (!primePromise) {
    primePromise = refreshSummary().catch(() => summary)
  }
  return primePromise
}

export function subscribeOffline(listener: (value: OfflineSummary) => void): () => void {
  listeners.add(listener)
  listener(summary)
  return () => listeners.delete(listener)
}

export function offlineSummary(): OfflineSummary { return summary }
export function isCached(id: string): boolean { return known.has(id) }

export async function getCachedRecord(id: string): Promise<OfflineRecord | undefined> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const done = txDone(tx)
  const record = await requestDone(tx.objectStore(STORE).get(id)) as OfflineRecord | undefined
  await done
  return record
}

/** A blob URL is reused for the whole session, so repeated plays never duplicate memory. */
export async function getCachedUrl(id: string): Promise<string | undefined> {
  const existing = objectUrls.get(id)
  if (existing) return existing
  const record = await getCachedRecord(id)
  if (!record?.blob || record.blob.size === 0) return undefined
  const url = URL.createObjectURL(record.blob)
  objectUrls.set(id, url)
  return url
}

export async function putCachedRecord(track: Track, blob: Blob, options: { pinned?: boolean; mime?: string; duration?: number } = {}): Promise<OfflineRecord> {
  if (!blob.size) throw new Error('Empty audio file')
  const db = await openDb()
  const previous = objectUrls.get(track.id)
  if (previous) {
    URL.revokeObjectURL(previous)
    objectUrls.delete(track.id)
  }
  const record: OfflineRecord = {
    id: track.id,
    track: { ...track, previewUrl: undefined, hls: false },
    blob,
    bytes: blob.size,
    mime: options.mime || blob.type || 'audio/mpeg',
    at: Date.now(),
    pinned: Boolean(options.pinned),
    duration: options.duration,
  }
  const tx = db.transaction(STORE, 'readwrite')
  const done = txDone(tx)
  tx.objectStore(STORE).put(record)
  await done
  await refreshSummary()
  return record
}

export async function removeCachedRecord(id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const done = txDone(tx)
  tx.objectStore(STORE).delete(id)
  await done
  const url = objectUrls.get(id)
  if (url) { URL.revokeObjectURL(url); objectUrls.delete(id) }
  await refreshSummary()
}

/** Clears only the automatic cache; files the listener explicitly downloaded stay. */
export async function clearAutomaticCache(): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const done = txDone(tx)
  const store = tx.objectStore(STORE)
  await new Promise<void>((resolve, reject) => {
    const request = store.openCursor()
    request.onerror = () => reject(request.error ?? new Error('Cannot clear cache'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) { resolve(); return }
      const record = cursor.value as OfflineRecord
      if (!record.pinned) {
        const url = objectUrls.get(record.id)
        if (url) { URL.revokeObjectURL(url); objectUrls.delete(record.id) }
        cursor.delete()
      }
      cursor.continue()
    }
  })
  await done
  await refreshSummary()
}

/** Least-recently-used automatic entries go first; explicit downloads are never pruned. */
export async function trimAutomaticCache(maxBytes: number): Promise<void> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const done = txDone(tx)
  const store = tx.objectStore(STORE)
  const rows: OfflineRecord[] = []
  await new Promise<void>((resolve, reject) => {
    const request = store.openCursor()
    request.onerror = () => reject(request.error ?? new Error('Cannot inspect cache'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) { resolve(); return }
      rows.push(cursor.value as OfflineRecord)
      cursor.continue()
    }
  })
  let autoBytes = rows.filter((row) => !row.pinned).reduce((sum, row) => sum + (Number(row.bytes) || 0), 0)
  if (autoBytes <= maxBytes) { await done; return }
  rows.sort((a, b) => a.at - b.at)
  for (const row of rows) {
    if (autoBytes <= maxBytes) break
    if (row.pinned) continue
    store.delete(row.id)
    const url = objectUrls.get(row.id)
    if (url) { URL.revokeObjectURL(url); objectUrls.delete(row.id) }
    autoBytes -= Number(row.bytes) || 0
  }
  await done
  await refreshSummary()
}

export async function cacheSizeOf(id: string): Promise<number> {
  return known.get(id)?.bytes ?? 0
}

export function knownTracks(): Map<string, Known> { return known }