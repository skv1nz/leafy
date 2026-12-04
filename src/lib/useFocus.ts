import { useEffect, useState } from 'react'

// A visible but unfocused window still gets a frame every vsync, so a player left behind another
// app keeps repainting a drifting backdrop nobody is looking at. Listening to music while working
// in something else is the normal way to use this app, so the animated decoration stops on blur
// and comes back the moment the window is focused again.
export function useWindowFocus(): boolean {
  const [focused, setFocused] = useState(() => (typeof document === 'undefined' ? true : document.hasFocus()))

  useEffect(() => {
    const onFocus = () => setFocused(true)
    const onBlur = () => setFocused(false)
    const onVisibility = () => setFocused(!document.hidden && document.hasFocus())
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return focused
}
