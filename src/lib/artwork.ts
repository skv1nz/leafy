import type { Track } from '../data/types'
import { paletteFromCanvas, paletteFromSeed, type Palette } from './color'
import { createArtwork, type Artwork } from './cover'

export function artworkFor(track: Track): Artwork {
  if (track.artworkUrl) {
    return { url: track.artworkUrl, palette: paletteFromSeed(track.seed) }
  }
  return createArtwork(track.seed)
}

// Replaying a track used to re-download the artwork, decode it and walk a 320x320 canvas
// again just to pick colours. One entry per artwork URL is enough.
const paletteCache = new Map<string, Palette | null>()
const PALETTE_CACHE_LIMIT = 240
let samplingCanvas: HTMLCanvasElement | null = null

export async function sampleRemotePalette(url: string): Promise<Palette | null> {
  if (paletteCache.has(url)) return paletteCache.get(url) ?? null
  const value = await sample(url)
  if (paletteCache.size >= PALETTE_CACHE_LIMIT) paletteCache.clear()
  paletteCache.set(url, value)
  return value
}

function sample(url: string): Promise<Palette | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const done = (value: Palette | null) => resolve(value)
    const timer = window.setTimeout(() => done(null), 8000)
    img.onload = () => {
      window.clearTimeout(timer)
      try {
        const canvas = samplingCanvas ?? (samplingCanvas = document.createElement('canvas'))
        canvas.width = 320
        canvas.height = 320
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return done(null)
        ctx.drawImage(img, 0, 0, 320, 320)
        done(paletteFromCanvas(canvas))
      } catch {
        done(null)
      }
    }
    img.onerror = () => {
      window.clearTimeout(timer)
      done(null)
    }
    img.src = url
  })
}
