import { useEffect, useMemo, useRef, useState } from 'react'
import { engine } from '../audio/engine'
import { useWindowFocus } from '../lib/useFocus'
import type { Palette } from '../lib/color'
import { rgbToHsl } from '../lib/color'
import { DEFAULT_THEME, themeHue, type Theme, type WeatherKind } from '../lib/theme'
import { loadBackgroundGif } from '../lib/backgroundStore'

type Props = { palette: Palette | null; playing?: boolean; theme?: Theme }

const DEFAULT_HUES = [140, 168, 96, 320]

// Slow drifts, two steps a second: far below the compositor's frame rate, and completely invisible
// at this speed, but it keeps the backdrop from asking for sixty full-window frames per second.
const DRIFT = [
  { dur: 41, from: [0, 0, 1], to: [5, 4, 1.07] },
  { dur: 47, from: [0, 0, 1.04], to: [-6, 5, 1] },
  { dur: 53, from: [0, 0, 1], to: [-4, -5, 1.06] },
  { dur: 37, from: [0, 2, 1.03], to: [7, -3, 1] },
]

/**
 * The four colour fields read the same numbers the old stylesheet did: a size in vmax, an anchor as
 * a fraction of the window (negative pushes past the edge), the layer opacity and the gradient stops.
 */
const BLOBS = [
  { size: 1.05, x: -0.28, y: -0.34, right: false, bottom: false, alpha: 0.55, outer: 0.6, mid: 0.2, midAt: 0.4 },
  { size: 0.92, x: -0.26, y: -0.3, right: true, bottom: false, alpha: 0.55, outer: 0.5, mid: 0.16, midAt: 0.42 },
  { size: 1.18, x: -0.34, y: -0.46, right: true, bottom: true, alpha: 0.55, outer: 0.42, mid: 0.14, midAt: 0.44 },
  { size: 0.76, x: -0.18, y: -0.3, right: false, bottom: true, alpha: 0.55, outer: 0.34, mid: 0.12, midAt: 0.45 },
]

// Two slow steps a second read as a drift; the previous half-second cadence repainted the whole
// backdrop twice as often for a difference nobody can see.
const MOTION_STEP_MS = 640
// Chromium can decode an animated GIF frame by frame, which lets the backdrop paint at its own
// pace instead of the compositor's. The <img> fallback only exists for engines without it.
const HAS_IMAGE_DECODER = typeof window !== 'undefined' &&
  typeof (window as unknown as { ImageDecoder?: unknown }).ImageDecoder === 'function'
// The backdrop bitmap: gradients this soft survive a five-fold upscale, and a small texture costs
// the compositor almost nothing, unlike the four full-window gradient layers it replaces.
const BACKDROP_PX = 560
const SPRITE_PX = 192

const backdropCache = new Map<string, HTMLCanvasElement>()

function blobSprite(hue: number, shape: (typeof BLOBS)[number]): HTMLCanvasElement {
  const key = hue.toFixed(1) + ':' + shape.outer + ':' + shape.mid + ':' + shape.midAt
  const cached = backdropCache.get(key)
  if (cached) return cached
  const sprite = document.createElement('canvas')
  sprite.width = SPRITE_PX
  sprite.height = SPRITE_PX
  const ctx = sprite.getContext('2d')
  if (ctx) {
    const half = SPRITE_PX / 2
    const paint = `hsl(${hue.toFixed(1)} 72% 42% /`
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half)
    gradient.addColorStop(0, `${paint} ${shape.outer})`)
    gradient.addColorStop(shape.midAt, `${paint} ${shape.mid})`)
    gradient.addColorStop(0.71, `${paint} 0)`)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, SPRITE_PX, SPRITE_PX)
  }
  // A palette that never repeats would grow this without bound over a long session.
  if (backdropCache.size > 24) backdropCache.clear()
  backdropCache.set(key, sprite)
  return sprite
}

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

// The backdrop used to be four full-window radial-gradient layers with will-change: transform.
// The compositor re-rasterised roughly fourteen million pixels of gradient twice a second, and the
// GPU process sat at a fifth of a core even in pause. The same four fields are painted into one
// small bitmap instead: the gradients are soft enough that a 760 px canvas stretched over the
// window is indistinguishable, and a repaint is a couple of drawImage calls.
export function Background({ palette, playing = false, theme = DEFAULT_THEME }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const gifCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const gifSourceRef = useRef<HTMLImageElement | null>(null)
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
  const baseFill = !staticBackground && theme.background ? theme.background : `hsl(${base.toFixed(1)} 32% 5%)`
  const hueKey = layers.map((hue) => hue.toFixed(1)).join('|')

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

  // An animated GIF as a full-window background is the most expensive thing this app can show:
  // the decoder hands over a fresh full-resolution frame and the compositor paints it across the
  // window dozens of times a second. The frames are decoded here instead and drawn into a 760 px
  // canvas at the GIF's own pace, so the compositor only ever sees one cheap texture.
  useEffect(() => {
    if (mode !== 'gif' || !gifUrl) return
    const canvas = gifCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return

    let alive = true
    let timer = 0
    let frame = 0
    let total = 1

    const size = () => {
      const scale = Math.min(1, BACKDROP_PX / Math.max(window.innerWidth, window.innerHeight, 1))
      canvas.width = Math.max(2, Math.round(window.innerWidth * scale))
      canvas.height = Math.max(2, Math.round(window.innerHeight * scale))
    }
    // background-size: cover, with the house colour behind whatever the GIF leaves transparent.
    const draw = (source: CanvasImageSource, width: number, height: number) => {
      const canvasWidth = canvas.width
      const canvasHeight = canvas.height
      if (canvasWidth < 2 || canvasHeight < 2 || !width || !height) return
      ctx.fillStyle = baseFill
      ctx.fillRect(0, 0, canvasWidth, canvasHeight)
      const cover = Math.max(canvasWidth / width, canvasHeight / height)
      const drawWidth = width * cover
      const drawHeight = height * cover
      ctx.drawImage(source, (canvasWidth - drawWidth) / 2, (canvasHeight - drawHeight) / 2, drawWidth, drawHeight)
    }

    size()
    const onResize = () => size()
    window.addEventListener('resize', onResize)
    // The cinema overlay is opaque and a hidden window shows nothing: the GIF sleeps in both
    // instead of decoding frames nobody can see.
    const covered = () => document.hidden || document.body.classList.contains('lyrics-full-open')

    type DecoderLike = {
      tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }
      decode: (options: { frameIndex: number }) => Promise<{ image: VideoFrame }>
    }
    const factory = (window as unknown as { ImageDecoder?: new (init: { data: ArrayBuffer; type: string }) => DecoderLike }).ImageDecoder

    const run = async () => {
      let decoder: DecoderLike | null = null
      if (factory) {
        try {
          const bytes = await (await fetch(gifUrl)).arrayBuffer()
          decoder = new factory({ data: bytes, type: 'image/gif' })
          await decoder.tracks.ready
          total = Math.max(1, decoder.tracks.selectedTrack?.frameCount ?? 1)
        } catch {
          decoder = null
        }
      }
      if (!alive) return
      if (!decoder) {
        // Without ImageDecoder the hidden <img> does the animating and this copies its frame.
        const image = gifSourceRef.current
        if (!image) return
        if (!image.complete) await new Promise<void>((resolve) => image.addEventListener('load', () => resolve(), { once: true }))
        const copy = () => { if (image.naturalWidth) draw(image, image.naturalWidth, image.naturalHeight) }
        copy()
        const loop = () => {
          if (!alive) return
          if (!covered()) copy()
          timer = window.setTimeout(loop, 1000 / 10)
        }
        timer = window.setTimeout(loop, 1000 / 10)
        return
      }
      const step = async () => {
        if (!alive) return
        if (covered()) {
          timer = window.setTimeout(() => { void step() }, 500)
          return
        }
        let wait = 1000 / 10
        try {
          const decoded = await decoder.decode({ frameIndex: frame })
          draw(decoded.image, decoded.image.displayWidth, decoded.image.displayHeight)
          // Durations are microseconds. A slow GIF keeps its own pace; a fast one is capped at ten
          // frames, which is what the eye reads behind a translucent interface. Together with the
          // smaller texture that is about half the compositor work of the first canvas build.
          const hold = (decoded.image.duration ?? 0) / 1000
          decoded.image.close()
          wait = Math.max(1000 / 10, Math.min(1000, hold || 1000 / 10))
        } catch {
          wait = 400
        }
        frame = (frame + 1) % total
        timer = window.setTimeout(() => { void step() }, wait)
      }
      void step()
    }
    void run()

    return () => {
      alive = false
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [mode, gifUrl, baseFill])
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || staticBackground) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    const sprites = layers.map((hue, index) => blobSprite(hue, BLOBS[index]))

    const paint = (seconds: number, level: number, still: boolean) => {
      const width = canvas.width
      const height = canvas.height
      if (width < 2 || height < 2) return
      ctx.fillStyle = baseFill
      ctx.fillRect(0, 0, width, height)
      const vmax = Math.max(width, height)
      // The old backdrop scaled the whole layer by up to 5% with the beat. The same swell is free
      // inside the bitmap: only the gradient radii grow, nothing is re-composited.
      const pulse = still ? 1 : 1 + Math.max(0, Math.min(0.14, level)) * 0.05
      DRIFT.forEach((drift, index) => {
        const shape = BLOBS[index]
        let shiftX = 0
        let shiftY = 0
        let scale = 1
        if (!still) {
          const cycle = (seconds / drift.dur) % 2
          const eased = 0.5 - 0.5 * Math.cos(Math.PI * (cycle > 1 ? 2 - cycle : cycle))
          shiftX = (drift.from[0] + (drift.to[0] - drift.from[0]) * eased) / 100
          shiftY = (drift.from[1] + (drift.to[1] - drift.from[1]) * eased) / 100
          scale = drift.from[2] + (drift.to[2] - drift.from[2]) * eased
        }
        const size = vmax * shape.size * scale * pulse
        const left = shape.right ? width * (1 - shape.x) - size : width * shape.x
        const top = shape.bottom ? height * (1 - shape.y) - size : height * shape.y
        ctx.globalAlpha = shape.alpha
        ctx.drawImage(sprites[index], left + shiftX * size, top + shiftY * size, size, size)
      })
      ctx.globalAlpha = 1
    }

    const resize = () => {
      const scale = Math.min(1, BACKDROP_PX / Math.max(window.innerWidth, window.innerHeight, 1))
      canvas.width = Math.max(2, Math.round(window.innerWidth * scale))
      canvas.height = Math.max(2, Math.round(window.innerHeight * scale))
      paint(performance.now() / 1000, 0, true)
    }
    resize()
    window.addEventListener('resize', resize)
    if (!animate) return () => window.removeEventListener('resize', resize)

    const step = () => {
      if (document.hidden || document.body.classList.contains('lyrics-full-open')) return
      paint(performance.now() / 1000, engine.level(), false)
    }
    step()
    const timer = window.setInterval(step, MOTION_STEP_MS)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('resize', resize)
    }
  }, [animate, hueKey, baseFill, staticBackground, theme.backgroundGif, mode])

  return (
    <>
      <div
        className="bg-blobs"
        data-active={animate ? 'true' : 'false'}
        data-mode={mode}
        aria-hidden="true"
        style={{ '--bg-base': baseFill } as React.CSSProperties}
      >
        {custom && theme.backgroundImage && (
          <span className="bg-photo" style={{ backgroundImage: `url("${theme.backgroundImage}")` }} />
        )}
        {mode === 'gif' && gifUrl && (
          <>
            {!HAS_IMAGE_DECODER && (
              <img ref={gifSourceRef} className="bg-gif-source" src={gifUrl} alt="" aria-hidden="true" />
            )}
            <canvas ref={gifCanvasRef} className="bg-canvas bg-canvas--gif" />
          </>
        )}
        <canvas ref={canvasRef} className="bg-canvas" />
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
