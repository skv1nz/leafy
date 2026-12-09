import { paletteFromCanvas, paletteFromSeed, type Palette } from './color'
import { rngFrom, type Rng } from './random'

export type Artwork = { url: string; palette: Palette }

const cache = new Map<string, Artwork>()

// Covers are deterministic for a seed, so the generated JPEGs are kept on disk. The next launch
// paints them straight from storage instead of drawing, reading back and encoding every cover.
// v2 stores only covers that are actually generated (remote artwork no longer creates a
// fallback canvas). The v1 blob grew to several megabytes of unused placeholders and was parsed
// synchronously on the first library paint, so it is dropped once instead of migrated.
const STORE_KEY = 'leafy.art.v2'
const STORE_LIMIT = 40
try { localStorage.removeItem('leafy.art.v1') } catch { /* private mode or quota */ }
const stored = new Map<string, Artwork>()
let storeLoaded = false
let saveHandle = 0

function loadStore() {
  if (storeLoaded) return
  storeLoaded = true
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return
    const data = JSON.parse(raw) as Record<string, Artwork>
    for (const [seed, art] of Object.entries(data)) {
      if (art && typeof art.url === 'string' && art.palette) stored.set(seed, art)
    }
  } catch { /* unreadable cache is not fatal */ }
}

function scheduleStore() {
  if (saveHandle) return
  saveHandle = window.setTimeout(() => {
    saveHandle = 0
    try {
      const entries = [...stored.entries()].slice(-STORE_LIMIT)
      localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(entries)))
    } catch { /* quota or private mode: keep the in-memory copy */ }
  }, 1600)
}

// Grain used to call the seeded rng once per pixel, which dominated startup artwork time.
// The offsets come from the same generator, laid out in a reusable table, so the look is unchanged.
const GRAIN_TABLE = new Float32Array(4096)
let grainReady = false

function grainTable(): Float32Array {
  if (!grainReady) {
    const rnd = rngFrom('art:grain')
    for (let i = 0; i < GRAIN_TABLE.length; i += 1) GRAIN_TABLE[i] = (rnd.next() - 0.5) * 46
    grainReady = true
  }
  return GRAIN_TABLE
}

function grain(ctx: CanvasRenderingContext2D, size: number, rng: Rng, alpha: number) {
  const img = ctx.getImageData(0, 0, size, size)
  const table = grainTable()
  const data = img.data
  let k = rng.int(0, table.length - 1)
  for (let i = 0; i < data.length; i += 4) {
    const n = table[k]
    k = (k + 1) & 4095
    data[i] = Math.min(255, Math.max(0, data[i] + n))
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + n))
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + n))
    data[i + 3] = Math.max(data[i + 3], 255 * alpha)
  }
  ctx.putImageData(img, 0, 0)
}
function vignette(ctx: CanvasRenderingContext2D, size: number) {
  const g = ctx.createRadialGradient(size * 0.5, size * 0.45, size * 0.2, size * 0.5, size * 0.5, size * 0.78)
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(1, 'rgba(0,0,0,0.42)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
}

function drawBloom(ctx: CanvasRenderingContext2D, size: number, rng: Rng, p: Palette) {
  const bg = ctx.createLinearGradient(0, 0, size, size)
  bg.addColorStop(0, p.base)
  bg.addColorStop(1, p.colors[3])
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, size, size)
  const cx = size * rng.range(0.36, 0.64)
  const cy = size * rng.range(0.36, 0.64)
  const petals = rng.int(9, 14)
  ctx.filter = 'blur(1.2px)'
  for (let i = 0; i < petals; i += 1) {
    const angle = (i / petals) * Math.PI * 2 + rng.range(-0.12, 0.12)
    const len = size * rng.range(0.24, 0.44)
    const width = size * rng.range(0.07, 0.16)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(angle)
    const grad = ctx.createLinearGradient(0, 0, len, 0)
    grad.addColorStop(0, p.colors[0])
    grad.addColorStop(1, p.colors[(i % 3) + 1])
    ctx.fillStyle = grad
    ctx.globalCompositeOperation = 'screen'
    ctx.globalAlpha = rng.range(0.35, 0.72)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.bezierCurveTo(len * 0.35, -width, len * 0.8, -width * 0.7, len, 0)
    ctx.bezierCurveTo(len * 0.8, width * 0.7, len * 0.35, width, 0, 0)
    ctx.fill()
    ctx.restore()
  }
  ctx.filter = 'none'
  ctx.globalAlpha = 1
}

function drawDrift(ctx: CanvasRenderingContext2D, size: number, rng: Rng, p: Palette) {
  ctx.fillStyle = p.base
  ctx.fillRect(0, 0, size, size)
  ctx.filter = `blur(${size * 0.09}px)`
  for (let i = 0; i < 5; i += 1) {
    const x = rng.range(size * 0.1, size * 0.9)
    const y = rng.range(size * 0.1, size * 0.9)
    const r = size * rng.range(0.18, 0.4)
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, p.colors[i % p.colors.length])
    g.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = g
    ctx.globalCompositeOperation = 'screen'
    ctx.globalAlpha = 0.82
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.filter = 'none'
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.lineWidth = 1
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath()
    ctx.arc(size * 0.5, size * 0.5, size * (0.24 + i * 0.09), 0, Math.PI * 2)
    ctx.stroke()
  }
}

function drawStrata(ctx: CanvasRenderingContext2D, size: number, rng: Rng, p: Palette) {
  const bg = ctx.createLinearGradient(0, 0, 0, size)
  bg.addColorStop(0, p.colors[2])
  bg.addColorStop(0.55, p.colors[1])
  bg.addColorStop(1, p.base)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, size, size)
  const rows = rng.int(16, 26)
  for (let r = 0; r < rows; r += 1) {
    const y = (r / rows) * size
    const amp = size * rng.range(0.01, 0.05) * (r / rows + 0.35)
    ctx.beginPath()
    ctx.lineWidth = rng.range(1, 3.4)
    ctx.strokeStyle = `rgba(255,255,255,${rng.range(0.05, 0.3).toFixed(3)})`
    for (let x = 0; x <= size; x += 6) {
      const yy = y + Math.sin((x / size) * Math.PI * rng.range(1.4, 3.2) + r) * amp
      if (x === 0) ctx.moveTo(x, yy)
      else ctx.lineTo(x, yy)
    }
    ctx.stroke()
  }
}

function drawMonolith(ctx: CanvasRenderingContext2D, size: number, rng: Rng, p: Palette) {
  ctx.fillStyle = p.base
  ctx.fillRect(0, 0, size, size)
  const two = rng.chance(0.5)
  ctx.fillStyle = p.colors[0]
  if (two) ctx.fillRect(0, 0, size, size * 0.56)
  else {
    ctx.beginPath()
    ctx.arc(size * 0.5, size * 0.52, size * 0.33, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.save()
  ctx.translate(size * rng.range(0.3, 0.7), size * rng.range(0.3, 0.7))
  ctx.rotate(rng.range(-0.5, 0.5))
  ctx.fillStyle = p.colors[1]
  ctx.globalCompositeOperation = 'difference'
  ctx.beginPath()
  ctx.arc(0, 0, size * rng.range(0.18, 0.3), 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = p.colors[4]
  ctx.lineWidth = size * 0.006
  ctx.strokeRect(size * 0.06, size * 0.06, size * 0.88, size * 0.88)
}

export function createArtwork(seed: string, size = 384): Artwork {
  const cached = cache.get(seed)
  if (cached) return cached
  loadStore()
  const ready = stored.get(seed)
  if (ready) {
    cache.set(seed, ready)
    return ready
  }
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { url: '', palette: paletteFromSeed(seed) }
  const rng = rngFrom(`art:${seed}`)
  const base = paletteFromSeed(seed)
  const variant = rng.int(0, 3)
  if (variant === 0) drawBloom(ctx, size, rng, base)
  else if (variant === 1) drawDrift(ctx, size, rng, base)
  else if (variant === 2) drawStrata(ctx, size, rng, base)
  else drawMonolith(ctx, size, rng, base)
  vignette(ctx, size)
  grain(ctx, size, rng, 0.94)
  const palette = paletteFromCanvas(canvas)
  const art = { url: canvas.toDataURL('image/jpeg', 0.86), palette }
  cache.set(seed, art)
  stored.set(seed, art)
  scheduleStore()
  return art
}

export function peekArtwork(seed: string): Artwork | undefined {
  return cache.get(seed)
}