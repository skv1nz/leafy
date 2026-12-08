const LEGACY_PREFIX = 'leefy.'
const PREFIX = 'leafy.'
const MARKER = 'leafy.migrated.v1'

/**
 * Everything the player stored before the rename lived under `leefy.*` keys. Copy each value
 * to its `leafy.*` twin once and drop the old entry, so the library, playlists, likes, account
 * and artwork cache survive the update without doubling the storage footprint.
 */
export function migrateLegacyStorage(): void {
  try {
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && key.startsWith(LEGACY_PREFIX) && !key.startsWith(PREFIX)) keys.push(key)
    }
    if (!keys.length) return
    for (const key of keys) {
      const target = PREFIX + key.slice(LEGACY_PREFIX.length)
      const value = localStorage.getItem(key)
      if (value === null) continue
      try {
        if (localStorage.getItem(target) === null) localStorage.setItem(target, value)
        localStorage.removeItem(key)
      } catch {
        // Quota exceeded: keep the legacy entry, the next launch can retry after space is freed.
      }
    }
    localStorage.setItem(MARKER, String(Date.now()))
  } catch {
    // Private mode and disabled storage still let the player start with defaults.
  }
}
