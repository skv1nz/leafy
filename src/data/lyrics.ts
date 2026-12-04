import type { LyricLine, Track } from './types'
import { rngFrom } from '../lib/random'

const RU_POOL = [
  'я оставляю свет в прихожей,',
  'чтобы ты нашёл дорогу',
  'город дышит в такт с тобой',
  'и не спрашивает имя',
  'между нами только воздух',
  'и немного тишины',
  'я считаю этажи до неба',
  'и теряю счёт на третьем',
  'дождь идёт вторые сутки',
  'и никто не виноват',
  'ты приходишь как весна —',
  'без предупреждения,',
  'медленно, как первый снег,',
  'как письмо без адреса',
  'и мы танцуем на кухне',
  'под невидимый оркестр',
  'всё, что было до тебя,',
  'стало просто подготовкой',
  'я запомню этот вечер',
  'по теплу твоих ладоней',
  'северный ветер в проводах',
  'поёт о том же, о чём мы',
  'небо цвета крепкого чая',
  'и время идёт по кругу',
]

const EN_POOL = [
  'I keep the hallway light on',
  'so you can find your way',
  'the city breathes in time with us',
  'and never asks for a name',
  'between us there is only air',
  'and a little bit of quiet',
  'counting floors up to the sky',
  'and losing count at three',
  'it has been raining for two days',
  'and nobody is to blame',
  'you arrive like early spring',
  'without a warning, slowly',
  'like the first snow of the year',
  'like a letter with no address',
  'we are dancing in the kitchen',
  'to an orchestra we cannot see',
  'everything that came before',
  'was just a rehearsal',
  'I will keep this evening',
  'in the warmth of both my hands',
  'northern wind inside the wires',
  'sings the thing we never said',
  'the sky is strong tea and honey',
  'and time goes around again',
]

const INSTRUMENTAL = new Set(['ambient', 'techno'])

const cache = new Map<string, LyricLine[]>()

const hasCyrillic = (value: string) => /[\u0400-\u04FF]/.test(value)

export function lyricsFor(track: Track): LyricLine[] {
  const cached = cache.get(track.id)
  if (cached) return cached
  if (INSTRUMENTAL.has(track.genre)) {
    cache.set(track.id, [])
    return []
  }
  const rng = rngFrom(`lyrics:${track.seed}`)
  const ru = hasCyrillic(track.title) || hasCyrillic(track.artist)
  const pool = ru ? RU_POOL : EN_POOL
  const lineCount = rng.int(14, 20)
  const start = 8
  const span = track.duration - start - 12
  const step = span / lineCount
  const used = new Set<number>()
  const lines: LyricLine[] = []
  for (let i = 0; i < lineCount; i += 1) {
    let pick = rng.int(0, pool.length - 1)
    let guard = 0
    while (used.has(pick) && guard < 40) {
      pick = (pick + 1) % pool.length
      guard += 1
    }
    used.add(pick)
    lines.push({ time: Number((start + i * step).toFixed(2)), text: pool[pick] })
  }
  const result = lines.sort((a, b) => a.time - b.time)
  cache.set(track.id, result)
  return result
}

export function activeLineIndex(lines: LyricLine[], position: number): number {
  if (lines.length === 0) return -1
  // Binary search over the sorted timestamps: exact at any queue length and cheap enough to call
  // several times a second even for a long spoken-word track.
  let low = 0
  let high = lines.length - 1
  let index = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lines[mid].time <= position) {
      index = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return index
}
