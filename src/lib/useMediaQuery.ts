import { useEffect, useState } from 'react'

// CSS hides the side panel on a narrow window, but React does not unmount it. The layout
// subscription lets timers that only serve that panel stop as soon as it leaves the screen.
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (typeof window === 'undefined' ? false : window.matchMedia(query).matches))
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}
