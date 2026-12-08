import type { Track } from '../data/types'
import { rngFrom } from '../lib/random'

const SAMPLE_RATE = 24000
const CHUNK_SECONDS = 10
const LEAD_SECONDS = 3
const TAIL_SECONDS = 1.5

const SCALES: Record<string, number[]> = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  pentatonic: [0, 3, 5, 7, 10],
}

const PROGRESSIONS = [
  [0, 5, 3, 4],
  [0, 3, 5, 4],
  [0, 4, 5, 3],
  [0, 2, 5, 4],
  [0, 5, 1, 4],
]

const midiToFreq = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12)

function noiseBuffer(ctx: BaseAudioContext, seconds: number, seed: number) {
  const rng = rngFrom(`noise:${seed}`)
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i += 1) data[i] = rng.next() * 2 - 1
  return buffer
}

type Pluck = {
  type: OscillatorType
  freq: number
  start: number
  dur: number
  peak: number
  cutoff: number
  detune?: number
}

function pluck(ctx: BaseAudioContext, dest: AudioNode, p: Pluck) {
  const osc = ctx.createOscillator()
  osc.type = p.type
  osc.frequency.value = p.freq
  if (p.detune) osc.detune.value = p.detune
  const filter = ctx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.frequency.value = Math.min(p.cutoff * 1.8, 12000)
  filter.Q.value = 0.7
  const gain = ctx.createGain()
  const attack = Math.min(0.02, p.dur * 0.2)
  gain.gain.setValueAtTime(0.0001, p.start)
  gain.gain.exponentialRampToValueAtTime(Math.max(p.peak, 0.0002), p.start + attack)
  gain.gain.exponentialRampToValueAtTime(0.0001, p.start + p.dur)
  osc.connect(filter)
  filter.connect(gain)
  gain.connect(dest)
  osc.start(p.start)
  osc.stop(p.start + p.dur + 0.05)
}

function padVoice(ctx: BaseAudioContext, dest: AudioNode, freq: number, start: number, dur: number, peak: number, detune: number) {
  const osc = ctx.createOscillator()
  osc.type = 'sawtooth'
  osc.frequency.value = freq
  osc.detune.value = detune
  const filter = ctx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.frequency.value = 980
  filter.Q.value = 1.2
  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.linearRampToValueAtTime(peak, start + dur * 0.35)
  gain.gain.linearRampToValueAtTime(0.0001, start + dur)
  osc.connect(filter)
  filter.connect(gain)
  gain.connect(dest)
  osc.start(start)
  osc.stop(start + dur + 0.1)
}

function kick(ctx: BaseAudioContext, dest: AudioNode, t: number, gain = 0.9) {
  const osc = ctx.createOscillator()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(132, t)
  osc.frequency.exponentialRampToValueAtTime(42, t + 0.14)
  const g = ctx.createGain()
  g.gain.setValueAtTime(gain, t)
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32)
  osc.connect(g)
  g.connect(dest)
  osc.start(t)
  osc.stop(t + 0.35)
}

function noiseHit(ctx: BaseAudioContext, dest: AudioNode, t: number, dur: number, hz: number, q: number, gain: number, noise: AudioBuffer, type: BiquadFilterType = 'bandpass') {
  const src = ctx.createBufferSource()
  src.buffer = noise
  const filter = ctx.createBiquadFilter()
  filter.type = type
  filter.frequency.value = hz
  filter.Q.value = q
  const g = ctx.createGain()
  g.gain.setValueAtTime(gain, t)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(filter)
  filter.connect(g)
  g.connect(dest)
  src.start(t)
  src.stop(t + dur + 0.02)
}

export type RenderOptions = { seconds?: number }

type Lead = { note: number; pos: number; dur: number }

function scheduleWindow(ctx: OfflineAudioContext, track: Track, from: number, to: number, seconds: number) {
  const rng = rngFrom(`synth:${track.seed}`)

  const master = ctx.createGain()
  master.gain.value = 0.82
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -18
  comp.knee.value = 22
  comp.ratio.value = 3.4
  comp.attack.value = 0.006
  comp.release.value = 0.24
  const air = ctx.createBiquadFilter()
  air.type = 'lowpass'
  // An offline render runs at 24 kHz, so its Nyquist limit is 12 kHz. Asking for 15.5 kHz made
 // Chromium clamp the value and log a warning on every track; sit just under the real limit instead.
 air.frequency.value = Math.min(12000, ctx.sampleRate * 0.48)
  master.connect(comp)
  comp.connect(air)
  air.connect(ctx.destination)

  // Dotted-eighth echoes on slower tracks need up to ~2.4 s. The old 1.2 s ceiling silently
 // clamped them, so the delay did not match the tempo and Chromium warned on every render.
 const delay = ctx.createDelay(2.6)
 delay.delayTime.value = Math.min(2.5, (240 / track.bpm) * 0.75)
  const delayTone = ctx.createBiquadFilter()
  delayTone.type = 'lowpass'
  delayTone.frequency.value = 2600
  const wet = ctx.createGain()
  wet.gain.value = 0.34
  delay.connect(delayTone)
  delayTone.connect(wet)
  wet.connect(master)

  const scaleName = rng.pick(Object.keys(SCALES))
  const scale = SCALES[scaleName]
  const rootMidi = rng.int(43, 52)
  const progression = rng.pick(PROGRESSIONS)
  const barDur = 240 / track.bpm
  const bars = Math.floor(seconds / barDur) - 1
  const noise = noiseBuffer(ctx, 1, Math.floor(rng.range(1, 1_000_000)))

  const kickSteps = new Set<number>([0, 8])
  if (rng.chance(0.7)) kickSteps.add(rng.pick([3, 6, 10, 11, 14]))
  if (rng.chance(0.35)) kickSteps.add(rng.pick([5, 13]))
  const hatSteps = new Set<number>()
  for (let i = 0; i < 16; i += 2) hatSteps.add(i)
  if (rng.chance(0.5)) for (let i = 1; i < 16; i += 4) hatSteps.add(i)

  const swing = rng.range(0, 0.05)
  const chordAt = (bar: number): number[] => {
    const degree = progression[bar % progression.length]
    const base = rootMidi + scale[degree % scale.length] + 12 * Math.floor(degree / scale.length)
    const third = base + scale[(degree + 2) % scale.length] % 12 + (degree + 2 >= scale.length ? 12 : 0) - (scale[(degree + 2) % scale.length] % 12)
    const fifth = base + 7
    const seventh = base + 10
    return [base, Math.round(third), fifth, seventh]
  }

  for (let bar = 0; bar < bars; bar += 1) {
    const barStart = bar * barDur
    const chord = chordAt(bar)
    const isIntro = bar < 2
    const isBreak = bar >= 2 && bar % 9 === 8
    const drums = !isIntro && !isBreak

    const bassPattern = isIntro ? [0] : rng.chance(0.5) ? [0, 6, 10, 14] : [0, 6, 12]

    const arp: Array<{ step: number; note: number }> = []
    let lead: Lead | null = null
    if (!isIntro) {
      const arpSteps = [0, 2, 4, 6, 8, 10, 12, 14]
      arpSteps.forEach((step, i) => {
        const skip = rng.chance(0.22)
        const note = chord[(i + bar) % chord.length] + 24
        if (!skip) arp.push({ step, note })
      })
      if (rng.chance(0.55)) {
        lead = {
          note: chord[rng.int(0, chord.length - 1)] + 12,
          pos: rng.range(0.2, 0.75),
          dur: rng.range(0.4, 0.9),
        }
      }
    }

    if (barStart > to || barStart + barDur * 1.35 < from) continue

    const base = barStart - from
    if (base >= 0) {
      chord.slice(1).forEach((note, index) => {
        padVoice(ctx, master, midiToFreq(note), base, barDur * 1.04, 0.055 + (isIntro ? 0.03 : 0), (index - 1) * 7)
      })
      padVoice(ctx, master, midiToFreq(chord[0] + 12), base, barDur * 0.98, isIntro ? 0.05 : 0.026, 3)
    }

    bassPattern.forEach((step) => {
      const t = base + (step / 16) * barDur * 4 + swing
      if (t < 0) return
      pluck(ctx, master, {
        type: 'triangle',
        freq: midiToFreq(chord[0] - 12),
        start: t,
        dur: barDur * (step === 0 ? 0.52 : 0.26),
        peak: isIntro ? 0.12 : 0.26,
        cutoff: 420,
      })
    })

    if (drums) {
      kickSteps.forEach((step) => {
        const t = base + (step / 16) * barDur * 4
        if (t >= 0) kick(ctx, master, t, 0.62)
      })
      hatSteps.forEach((step, i) => {
        const t = base + (step / 16) * barDur * 4 + swing
        if (t >= 0) noiseHit(ctx, master, t, 0.055, 8200, 0.9, i % 2 === 0 ? 0.075 : 0.045, noise, 'highpass')
      })
      ;[4, 12].forEach((step) => {
        const t = base + (step / 16) * barDur * 4
        if (t >= 0) noiseHit(ctx, master, t, 0.17, 1750, 0.7, 0.11, noise)
      })
      if (bar % 4 === 3) {
        const t = base + barDur * 0.96
        if (t >= 0) noiseHit(ctx, master, t, 0.42, 3800, 0.5, 0.075, noise, 'highpass')
      }
    }

    arp.forEach(({ step, note }) => {
      const t = base + (step / 16) * barDur * 4 + swing
      if (t < 0) return
      pluck(ctx, delay, {
        type: 'triangle',
        freq: midiToFreq(note),
        start: t,
        dur: barDur * 0.22,
        peak: 0.075,
        cutoff: 2600,
      })
    })

    if (lead) {
      const t = base + barDur * lead.pos
      if (t >= 0) {
        pluck(ctx, master, {
          type: 'sine',
          freq: midiToFreq(lead.note),
          start: t,
          dur: barDur * lead.dur,
          peak: 0.1,
          cutoff: 3000,
        })
      }
    }
  }

  const vinyl = ctx.createBufferSource()
  vinyl.buffer = noise
  vinyl.loop = true
  const vinylFilter = ctx.createBiquadFilter()
  vinylFilter.type = 'bandpass'
  vinylFilter.frequency.value = 3400
  vinylFilter.Q.value = 0.6
  const vinylGain = ctx.createGain()
  vinylGain.gain.value = 0.012
  vinyl.connect(vinylFilter)
  vinylFilter.connect(vinylGain)
  vinylGain.connect(master)
  vinyl.start(0)
}

type Chunk = { start: number; span: number; from: number; to: number; frames: number }

// One window per free core, minus two: the audio thread and the interface still need to run while a
// track assembles, and a burst that takes every core makes the window jitter. Eight windows cover the
// whole track in one round, so this is also the point where more workers stop helping.
const RENDER_WORKERS = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 2))

export async function renderTrackAudio(track: Track, options: RenderOptions = {}): Promise<AudioBuffer> {
  const seconds = options.seconds ?? 78
  const OfflineCtor = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext
  const totalFrames = Math.ceil(SAMPLE_RATE * seconds)

  const chunks: Chunk[] = []
  for (let start = 0; start < seconds; start += CHUNK_SECONDS) {
    const span = Math.min(CHUNK_SECONDS, seconds - start)
    const from = Math.max(0, start - LEAD_SECONDS)
    const to = Math.min(seconds, start + span + TAIL_SECONDS)
    chunks.push({ start, span, from, to, frames: Math.max(1, Math.ceil((to - from) * SAMPLE_RATE)) })
  }

  const render = (chunk: Chunk) => {
    const ctx = new OfflineCtor(2, chunk.frames, SAMPLE_RATE)
    scheduleWindow(ctx, track, chunk.from, chunk.to, seconds)
    return ctx.startRendering()
  }

  // The windows are independent — same seed, no shared state — so they render in parallel instead of
  // one after another. The same third of a core-second goes into the track either way, but the wait
  // before the first note drops from the sum of the windows to the longest one.
  const out = new OfflineCtor(2, 1, SAMPLE_RATE).createBuffer(2, totalFrames, SAMPLE_RATE)
  const results = new Array<AudioBuffer | null>(chunks.length).fill(null)
  let next = 0

  const worker = async () => {
    while (next < chunks.length) {
      const index = next
      next += 1
      results[index] = await render(chunks[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(RENDER_WORKERS, chunks.length) }, worker))

  chunks.forEach((chunk, index) => {
    const rendered = results[index]
    if (!rendered) return
    const offset = Math.max(0, Math.round((chunk.start - chunk.from) * SAMPLE_RATE))
    const writeAt = Math.round(chunk.start * SAMPLE_RATE)
    const count = Math.max(0, Math.min(Math.round(chunk.span * SAMPLE_RATE), totalFrames - writeAt, rendered.length - offset))
    for (let ch = 0; ch < 2; ch += 1) {
      out.getChannelData(ch).set(rendered.getChannelData(ch).subarray(offset, offset + count), writeAt)
    }
  })

  return out
}

export const SYNTH_SAMPLE_RATE = SAMPLE_RATE