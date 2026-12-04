import type { Track } from './types'

/**
 * The shipped catalog is intentionally empty: nothing here is a real recording, and demo rows
 * named after made-up artists were exactly the noise the listener asked to remove. Everything
 * on screen now comes from the sources or from the listener's own library. The shape stays for
 * callers that still use it as an empty fallback.
 */
export const CATALOG: Track[] = []

export const ARTISTS: string[] = []

export const ALL_TAGS: string[] = []

export function trackById(id: string | null): Track | undefined {
 if (!id) return undefined
 return CATALOG.find((track) => track.id === id)
}