import { useEffect, useMemo, useRef, useState } from 'react'
import { engine } from '../audio/engine'
import { useWindowFocus } from '../lib/useFocus'
import type { Palette } from '../lib/color'
import { rgbToHsl } from '../lib/color'
import { DEFAULT_THEME, themeHue, type Theme, type WeatherKind } from '../lib/theme'
import { loadBackgroundGif } from '../lib/backgroundStore'

type Props = { palette: Palette | null; playing?: boolean; theme?: Theme }

const DEFAULT_HUES = [140, 168, 96, 320]

// Slow drifts, six steps a second: far below the compositor's frame rate, and completely invisible
// at this speed, but it keeps the backdrop from asking for sixty full-window frames per second.
const DRIFT = [
  { dur: 41, from: [0, 0, 1], to: [5, 4, 1.07] },
  { dur: 47, from: [0, 0, 1.04], to: [-6, 5, 1] },
  { dur: 53, from: [0, 0, 1], to: [-4, -5, 1.06] },
  { dur: 37, from: [0, 2, 1.03], to: [7, -3, 1] },
]

const MOTION_STEP_MS = 500

// The weather is a handful of compositor-only transform/opacity loops. Nothing is measured or
// written from JavaScript after mount, and the numbers are deterministic so the pattern does not
// jump around between renders.
const WEATHER_COUNT: Record<Exclude<WeatherKind, 'off'>, number> = { rain: 22, snow: 16, leaves: 12 }
const WEATHER_HUES: Record<Exclude<WeatherKind, 'off'>, string> = {
  rain: '190 70% 78%',
  snow: '200 40% 96%',
  leaves: '110 52% 64%',
}

function weatherHash(index: number, salt: number): number {
  let value = Math.imul(index + 1, 2654435761) ^ Math.imul(salt + 1, 40503)
  value ^= value >>> 15
  value = Math.imul(value, 2246822519)
  value ^= value >>> 13
  return (value >>> 0) / 4294967296
}

function Weather({ kind, level, active }: { kind: Exclude<WeatherKind, 'off'>; level: number; active: boolean }) {
  const count = WEATHER_COUNT[kind]
  const particles = useMemo(() => Array.from({ length: count }, (_, index) => ({
    x: weatherHash(index, 11) * 100,
    delay: -weatherHash(index, 12) * (kind === 'rain' ? 1.6 : 14),
    duration: kind === 'rain'
      ? 0.7 + weatherHash(index, 13) * 0.7
      : kind === 'snow' ? 10 + weatherHash(index, 14) * 9 : 9 + weatherHash(index, 15) * 7,
    size: kind === 'rain' ? 1 : 3 + weatherHash(index, 16) * (kind === 'leaves' ? 5 : 4),
    drift: (weatherHash(index, 17) - 0.5) * (kind === 'rain' ? 12 : 26),
    fade: 0.25 + weatherHash(index, 18) * 0.55,
  })), [kind, count])
  return (
    <div
      className="weather"
      data-kind={kind}
      data-active={active ? 'true' : 'false'}
      aria-hidden="true"
      style={{ '--weather-opacity': String(level) } as React.CSSProperties}
    >
      {particles.map((particle, index) => (
        <i
          key={index}
          style={{
            '--wx': `${particle.x.toFixed(2)}%`,
            '--wdelay': `${particle.delay.toFixed(2)}s`,
            '--wdur': `${particle.duration.toFixed(2)}s`,
            '--wsize': `${particle.size.toFixed(1)}px`,
            '--wdrift': `${particle.drift.toFixed(1)}vw`,
            '--wfade': String(particle.fade),
            '--wcolor': WEATHER_HUES[kind],
          } as React.CSSProperties}
        />
      ))}
    </div>
  )
}

const hueOf = (color: string | undefined, fallback: number) => {
  if (!color) return fallback
  const match = /hsl\((\d+(?:\.\d+)?)/i.exec(color)
  return match ? Number(match[1]) : fallback
}

 // The backdrop is four slowly drifting gradient layers composited by the browser,
 // so the main thread stays idle; one slow timer drives them only while playing.
export function Background({ palette, playing = false, theme = DEFAULT_THEME }: Props) {
  const ref = useRef<HTMLDivElement | null>(null)
  const blobs = useRef<(HTMLSpanElement | null)[]>([])
  const focused = useWindowFocus()
  const mode = theme.backgroundMode
  const custom = mode === 'custom'
  const staticBackground = mode !== 'cover'
  const animate = playing && focused && theme.liveBackground && !staticBackground
  const [gifUrl, setGifUrl] = useState('')

 const hues = palette
 ? [
 hueOf(palette.colors[0], DEFAULT_HUES[0]),
 hueOf(palette.colors[1], DEFAULT_HUES[1]),
 hueOf(palette.colors[2], DEFAULT_HUES[2]),
 hueOf(palette.colors[4] ?? palette.colors[3], DEFAULT_HUES[3]),
 ]
 : DEFAULT_HUES
 const base = palette ? hueOf(palette.base, 130) : 130
 const customHue = themeHue(theme.accent)
 // A chosen accent recolours the two bright layers; the cover keeps the quiet ones, so a
 // custom theme reads as the same interface rather than a different app.
 const layers = customHue === null ? hues : [customHue, hues[1], customHue, hues[3]]

  useEffect(() => {
    if (mode !== 'gif' || theme.backgroundGif !== 'stored') {
      setGifUrl('')
      return
    }
    let alive = true
    let url = ''
    void loadBackgroundGif().then((blob) => {
      if (!alive || !blob) return
      url = URL.createObjectURL(blob)
      setGifUrl(url)
    }).catch(() => undefined)
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [mode, theme.backgroundGif])

 useEffect(() => {
 const node = ref.current
 if (!node) return
 if (!animate) {
 node.style.setProperty('--bg-pulse', '0')
 return
 }
 // One timer drives the drift and the audio pulse. Every transform change makes the
 // compositor re-render four full-window radial gradients, which costs about 3% of a
 // core at six updates a second. At two it is invisible and nearly free: the drift is
 // slow enough that half-second steps read as continuous motion.
 const step = () => {
 // The cinema overlay has its own opaque cover backdrop. Moving gradients underneath it are
 // invisible, so skip the work until the listener leaves full screen.
 if (document.body.classList.contains('lyrics-full-open')) return
 const seconds = performance.now() / 1000
 DRIFT.forEach((drift, index) => {
 const blob = blobs.current[index]
 if (!blob) return
 const cycle = (seconds / drift.dur) % 2
 const t = cycle > 1 ? 2 - cycle : cycle
 const eased = 0.5 - 0.5 * Math.cos(Math.PI * t)
 const x = drift.from[0] + (drift.to[0] - drift.from[0]) * eased
 const y = drift.from[1] + (drift.to[1] - drift.from[1]) * eased
 const scale = drift.from[2] + (drift.to[2] - drift.from[2]) * eased
 blob.style.transform = `translate3d(${x.toFixed(2)}%, ${y.toFixed(2)}%, 0) scale(${scale.toFixed(3)})`
 })
 node.style.setProperty('--bg-pulse', engine.level().toFixed(3))
 }
 step()
 const timer = window.setInterval(step, MOTION_STEP_MS)
 return () => {
 window.clearInterval(timer)
 node.style.setProperty('--bg-pulse', '0')
 }
 }, [animate])

  return (
    <>
      <div
        ref={ref}
        className="bg-blobs"
        data-active={animate ? 'true' : 'false'}
        data-mode={mode}
        aria-hidden="true"
        style={{
          '--bg-base': mode !== 'cover' && theme.background ? theme.background : `hsl(${base.toFixed(1)} 32% 5%)`,
          '--bg-h1': hues[0].toFixed(1),
          '--bg-h2': hues[1].toFixed(1),
          '--bg-h3': hues[2].toFixed(1),
          '--bg-h4': hues[3].toFixed(1),
        } as React.CSSProperties}
      >
        {custom && theme.backgroundImage && (
          <span className="bg-photo" style={{ backgroundImage: `url("${theme.backgroundImage}")` }} />
        )}
        {mode === 'gif' && gifUrl && (
          <span className="bg-photo bg-photo--gif" style={{ backgroundImage: `url("${gifUrl}")` }} />
        )}
        <span ref={(el) => { blobs.current[0] = el }} className="bg-blob bg-blob--a" />
        <span ref={(el) => { blobs.current[1] = el }} className="bg-blob bg-blob--b" />
        <span ref={(el) => { blobs.current[2] = el }} className="bg-blob bg-blob--c" />
        <span ref={(el) => { blobs.current[3] = el }} className="bg-blob bg-blob--d" />
      </div>
      <div className="bg-vignette" aria-hidden="true" />
      <div className="bg-grain" aria-hidden="true" />
 {theme.weather !== 'off' && theme.weatherLevel > 0 && (
 <Weather kind={theme.weather} level={theme.weatherLevel} active={playing && focused} />
 )}
    </>
  )
}

export function coverGlow(palette: Palette | null): string {
  if (!palette) return 'rgba(0,0,0,0)'
  const parsed = rgbToHsl(0, 0, 0)
  void parsed
  return palette.colors[0]
}
