// Synthesised tracks are deterministic: the same seed always produces the same minute and a half of
// audio. That makes them worth keeping between launches — the second listen of a track then costs a
// twenty-millisecond read instead of half a second of DSP on every core.
const DB_NAME = 'leefy.audio'
const STORE = 'tracks'
const DB_VERSION = 1
// Bump when the synthesiser changes: old entries stop matching and quietly get replaced.
const AUDIO_VERSION = 2
const LIMIT = 6

type StoredTrack = { key: string; at: number; rate: number; channels: ArrayBuffer[] }

let dbPromise: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return }
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
  return dbPromise
}

const keyFor = (id: string) => `${AUDIO_VERSION}:${id}`

export async function readCachedAudio(id: string, ctx: BaseAudioContext): Promise<AudioBuffer | null> {
  const db = await open()
  if (!db) return null
  const record = await new Promise<StoredTrack | null>((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(keyFor(id))
      request.onsuccess = () => resolve((request.result as StoredTrack | undefined) ?? null)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  if (!record || !Array.isArray(record.channels) || record.channels.length === 0 || !(record.rate > 0)) return null
  const frames = record.channels[0].byteLength / 2
  if (!Number.isFinite(frames) || frames < 1) return null
  try {
    const buffer = ctx.createBuffer(record.channels.length, frames, record.rate)
    for (let channel = 0; channel < record.channels.length; channel += 1) {
      const source = new Int16Array(record.channels[channel])
      const target = buffer.getChannelData(channel)
      for (let i = 0; i < frames; i += 1) target[i] = source[i] / 32767
    }
    return buffer
  } catch {
    return null
  }
}

function put(db: IDBDatabase, record: StoredTrack): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).put(record)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

function trim(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).getAll()
      request.onsuccess = () => {
        const all = (request.result as StoredTrack[]) ?? []
        if (all.length <= LIMIT) { resolve(); return }
        const extra = all.sort((a, b) => a.at - b.at).slice(0, all.length - LIMIT)
        for (const item of extra) {
          try { db.transaction(STORE, 'readwrite').objectStore(STORE).delete(item.key) } catch { /* ignore */ }
        }
        resolve()
      }
      request.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function writeCachedAudio(id: string, buffer: AudioBuffer): Promise<void> {
  const db = await open()
  if (!db) return
  const channels: ArrayBuffer[] = []
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel)
    const pcm = new Int16Array(data.length)
    for (let i = 0; i < data.length; i += 1) {
      const value = data[i]
      pcm[i] = value <= -1 ? -32768 : value >= 1 ? 32767 : (value * 32767) | 0
    }
    channels.push(pcm.buffer)
  }
  await put(db, { key: keyFor(id), at: Date.now(), rate: buffer.sampleRate, channels })
  await trim(db)
}

// Encoding and storing a minute and a half of audio costs tens of milliseconds, and it happens right
// when the first note starts, so it waits for idle time instead of competing with playback.
export function scheduleCacheWrite(id: string, buffer: AudioBuffer) {
  const run = () => { void writeCachedAudio(id, buffer) }
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number }).requestIdleCallback
  if (idle) idle(run, { timeout: 5000 })
  else window.setTimeout(run, 2000)
}
