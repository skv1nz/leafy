import type { SourceId, Track } from './types'
import { rngFrom } from '../lib/random'

export type SeriesPoint = { month: string; value: number }

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export function monthlySeries(track: Track): SeriesPoint[] {
  const rng = rngFrom(`series:${track.seed}`)
  const base = track.monthlyListeners
  return MONTH_KEYS.map((month, index) => {
    const wave = Math.sin((index / 11) * Math.PI * 1.6 + rng.range(0, 0.8)) * 0.22
    const growth = (index / 11) * 0.35
    const noise = rng.range(-0.08, 0.08)
    return { month, value: Math.max(120, Math.round(base * (0.68 + growth + wave + noise))) }
  })
}

export function platformBreakdown(track: Track): Array<{ id: SourceId; value: number }> {
  const entries = Object.entries(track.streams) as Array<[SourceId, number]>
  return entries
    .filter(([, value]) => typeof value === 'number' && value > 0)
    .map(([id, value]) => ({ id, value }))
    .sort((a, b) => b.value - a.value)
}

export function totalStreams(track: Track): number {
  return Object.values(track.streams).reduce((sum, value) => sum + (value ?? 0), 0)
}
