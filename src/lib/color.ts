import { rngFrom } from './random'

export type Palette = {
  colors: string[]
  base: string
  accent: string
  accentSoft: string
  glow: string
  ink: string
}

export type Hsl = { h: number; s: number; l: number }

export const hsl = (h: number, s: number, l: number, a = 1): string =>
  a >= 1 ? `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%)` : `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}% / ${a})`

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sn = s / 100
  const ln = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = sn * Math.min(ln, 1 - ln)
  const f = (n: number) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)]
}

export function rgbToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  const l = (max + min) / 2
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  return { h, s: s * 100, l: l * 100 }
}

/** A readable dark-world palette derived from one hue anchor. */
export function paletteFromHue(anchor: number, secondary: number): Palette {
  const h1 = ((anchor % 360) + 360) % 360
  const h2 = ((secondary % 360) + 360) % 360
  const colors = [
    hsl(h1, 62, 58),
    hsl(h2, 68, 52),
    hsl((h1 + 34) % 360, 48, 66),
    hsl((h2 + 300) % 360, 40, 38),
    hsl(h1, 24, 78),
  ]
  return {
    colors,
    base: hsl(h1, 26, 7),
    accent: hsl(h1, 74, 62),
    accentSoft: hsl(h1, 60, 72, 0.16),
    glow: hsl((h2 + 12) % 360, 72, 56),
    ink: hsl(h1, 18, 93),
  }
}

export function paletteFromSeed(seed: string): Palette {
  const rng = rngFrom(`palette:${seed}`)
  const anchor = rng.range(0, 360)
  const spread = rng.pick([24, 40, 120, 155, 200])
  return paletteFromHue(anchor, anchor + spread)
}

/** Sample a rendered cover and keep the loudest hues, so the UI follows the art. */
// One probe canvas for every cover instead of a fresh element per call.
let probeCanvas: HTMLCanvasElement | null = null

export function paletteFromCanvas(canvas: HTMLCanvasElement): Palette {
  const size = 48
  const probe = probeCanvas ?? (probeCanvas = document.createElement('canvas'))
  probe.width = size
  probe.height = size
  const ctx = probe.getContext('2d', { willReadFrequently: true })
  if (!ctx) return paletteFromSeed(canvas.toDataURL().slice(-32))
  ctx.drawImage(canvas, 0, 0, size, size)
  const { data } = ctx.getImageData(0, 0, size, size)
  type Bucket = { weight: number; h: number; s: number; l: number }
  const buckets = new Map<number, Bucket>()
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a < 200) continue
    const color = rgbToHsl(data[i], data[i + 1], data[i + 2])
    if (color.l < 6 || color.l > 96) continue
    const bin = Math.round(color.h / 20) % 18
    const weight = 1 + color.s / 100
    const prev = buckets.get(bin)
    if (!prev) buckets.set(bin, { weight, h: color.h, s: color.s, l: color.l })
    else {
      prev.h = (prev.h * prev.weight + color.h * weight) / (prev.weight + weight)
      prev.s = (prev.s * prev.weight + color.s * weight) / (prev.weight + weight)
      prev.l = (prev.l * prev.weight + color.l * weight) / (prev.weight + weight)
      prev.weight += weight
    }
  }
  const ranked = [...buckets.values()].sort((a, b) => b.weight * (0.4 + b.s / 100) - a.weight * (0.4 + a.s / 100))
  if (ranked.length === 0) return paletteFromSeed('fallback')
  const first = ranked[0]
  const second = ranked[1] ?? ranked[0]
  const accent = hsl(first.h, Math.min(88, Math.max(58, first.s)), 60)
  const glowHue = (second.h + 16) % 360
  return {
    colors: ranked.slice(0, 5).map((b) => hsl(b.h, Math.max(38, Math.min(84, b.s)), Math.max(34, Math.min(72, b.l)))),
    base: hsl(first.h, Math.min(34, Math.max(18, first.s * 0.5)), 6),
    accent,
    accentSoft: hsl(first.h, 70, 70, 0.14),
    glow: hsl(glowHue, 70, 58),
    ink: hsl(first.h, 20, 94),
  }
}

export function paletteVars(p: Palette): Record<string, string> {
  return {
    '--accent': p.accent,
    '--accent-soft': p.accentSoft,
    '--glow': p.glow,
    '--surface-tint': p.base,
    '--ink-tint': p.ink,
    '--c1': p.colors[0],
    '--c2': p.colors[1] ?? p.colors[0],
    '--c3': p.colors[2] ?? p.colors[0],
  }
}