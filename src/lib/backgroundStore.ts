// Legacy name kept so a stored background survives the rename.
const DB_NAME = 'leefy.media.v1'
const STORE = 'backgrounds'
const KEY = 'gif'
const VERSION = 1

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('background-db'))
  })
  dbPromise = pending
  return pending
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('background-db'))
    tx.onabort = () => reject(tx.error ?? new Error('background-db'))
  })
}

/**
 * An animated GIF at monitor resolution is far too large for localStorage. The bytes live in
 * IndexedDB; the theme only remembers that a GIF is stored, so settings stay tiny and portable.
 */
export async function saveBackgroundGif(blob: Blob): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const complete = done(tx)
  tx.objectStore(STORE).put(blob, KEY)
  await complete
}

export async function loadBackgroundGif(): Promise<Blob | undefined> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const complete = done(tx)
  const request = tx.objectStore(STORE).get(KEY)
  const value = await new Promise<unknown>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('background-db'))
  })
  await complete
  return value instanceof Blob ? value : undefined
}

export async function clearBackgroundGif(): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const complete = done(tx)
  tx.objectStore(STORE).delete(KEY)
  await complete
}
