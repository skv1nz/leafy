import { useEffect, useRef } from 'react'
import type { Track } from '../data/types'

/**
 * Resolve the first few streams of a list after the page has painted. A click on a row then
 * skips the SoundCloud lookup and starts from an already warmed edge, while a long list never
 * pays for hundreds of requests nobody asked for.
 */
export function usePrewarm(tracks: Track[], prewarm: (track: Track) => void, limit = 6) {
  const callback = useRef(prewarm)
  callback.current = prewarm
  const key = tracks.slice(0, limit).map((track) => track.id).join('|')
  useEffect(() => {
    if (!key) return
    const timer = window.setTimeout(() => {
      for (const track of tracks.slice(0, limit)) callback.current(track)
    }, 600)
    return () => window.clearTimeout(timer)
    // tracks is represented by the id key on purpose: parents rebuild the array on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, limit])
}
