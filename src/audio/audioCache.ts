// Synthesised tracks are deterministic: the same seed always produces the same minute and a half of
// audio. That makes them worth keeping between launches — the second listen of a track then costs a
// twenty-millisecond read instead of half a second of DSP on every core.
// Kept under the legacy name on purpose: renaming the database would orphan every cached track.
const DB_NAME = 'leefy.audio'
const STORE = 'tracks'
const DB_VERSION = 1
// Bump when the synthesiser changes: old entries stop matching and quietly get replaced.
// Version 3: version 2 wrote its channels through `pcm.buffer` and the structured-clone step stored
// booleans instead of PCM, so every cached track came back as NaN samples — silence in the player.
const AUDIO_VERSION = 3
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
  // A corrupt entry must not become a track that plays for its whole length in silence.
  const readable = record.channels.every((channel) => channel instanceof ArrayBuffer && channel.byteLength >= 2)
  if (!readable) {
    void drop(db, record.key)
    return null
  }
  const frames = record.channels[0].byteLength / 2
  if (!Number.isFinite(frames) || frames < 1) return null
  try {
    const buffer = ctx.createBuffer(record.channels.length, frames, record.rate)
    for (let channel = 0; channel < record.channels.length; channel += 1) {
      const source = new Int16Array(record.channels[channel])
      const target = buffer.getChannelData(channel)
      for (let i = 0; i < frames; i += 1) target[i] = source[i] / 32767
    }
    // A buffer of NaN samples is technically audio and practically silence, so it counts as a miss.
    if (!bufferAudible(buffer)) {
      void drop(db, record.key)
      return null
    }
    return buffer
  } catch {
    return null
  }
}

/** False when the samples are not real numbers (a corrupt cache entry) or too quiet to be audio. */
function bufferAudible(buffer: AudioBuffer): boolean {
  let peak = 0
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel)
    for (let i = 0; i < data.length; i += 97) {
      const value = data[i]
      if (!Number.isFinite(value)) return false
      const level = value < 0 ? -value : value
      if (level > peak) peak = level
    }
  }
  return peak > 0.001
}

function drop(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(key)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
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
        const prefix = keyFor('')
        // Entries from an older synthesiser version are dead weight: nothing reads them again.
        const stale = all.filter((item) => !item.key.startsWith(prefix))
        const fresh = all.filter((item) => item.key.startsWith(prefix))
        const extra = fresh.sort((a, b) => a.at - b.at).slice(0, Math.max(0, fresh.length - LIMIT)).concat(stale)
        if (extra.length === 0) { resolve(); return }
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
    // Copy, not the live buffer: structured clone keeps a typed array's element kind, so a raw
    // ArrayBuffer can land in the store as booleans and every readback turns into NaN.
    channels.push(pcm.buffer.slice(0))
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
