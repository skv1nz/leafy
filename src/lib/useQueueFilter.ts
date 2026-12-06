import { useDeferredValue, useMemo, useState } from 'react'
import type { Track } from '../data/types'

const normalize = (value: string) => value.toLocaleLowerCase().replace(/ё/g, 'е')

/**
 * Queue search stays local to the panel. The deferred value keeps a fast typist's
 * keystrokes ahead of a long list, while the tracks themselves never leave the store.
 */
export function useQueueFilter(tracks: Track[]) {
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  const needle = normalize(deferred.trim())
  const shown = useMemo(() => {
    if (!needle) return tracks
    return tracks.filter((track) => (
      normalize(`${track.title} ${track.artist} ${track.album}`).includes(needle)
    ))
  }, [tracks, needle])
  return {
    query,
    setQuery,
    shown,
    filtering: needle.length > 0,
    pending: query !== deferred,
  }
}
