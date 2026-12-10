import type { Track } from '../data/types'
import { EQ_BANDS } from './eq'
import { renderTrackAudio } from './synth'
import { readCachedAudio, scheduleCacheWrite } from './audioCache'
import { mediaProxyUrl } from '../lib/media'

type HlsModule = { isSupported: () => boolean; DefaultConfig?: { loader?: unknown } }

/**
 * SoundCloud serves HLS from CDN hosts that answer with a 206 but no `Access-Control-Allow-Origin`,
 * so the browser refuses the segment even though the playlist itself loaded. Every HLS request goes
 * through the local media proxy instead: it is same-origin, adds the CORS headers and passes Range.
 */
function proxiedHlsConfig(Hls: HlsModule): ConstructorParameters<typeof import('hls.js').default>[0] {
  const config: Record<string, unknown> = {
 enableWorker: true,
 lowLatencyMode: false,
 maxBufferLength: 12,
 startFragPrefetch: true,
 manifestLoadingTimeOut: 12000,
 manifestLoadingMaxRetry: 1,
 levelLoadingTimeOut: 8000,
 levelLoadingMaxRetry: 1,
 playlistLoadingTimeOut: 8000,
 playlistLoadingMaxRetry: 1,
 fragLoadingTimeOut: 8000,
 fragLoadingMaxRetry: 1,
}
  const Base = Hls.DefaultConfig?.loader
  if (typeof Base === 'function') {
    type LoaderBase = new (config: unknown) => { load(context: { url?: string }, config: unknown, callbacks: unknown): void }
    const Proxied = class extends (Base as LoaderBase) {
      load(context: { url?: string }, setup: unknown, callbacks: unknown) {
        const url = context?.url ? mediaProxyUrl(context.url) : undefined
        super.load(url && url !== context.url ? { ...context, url } : context, setup, callbacks)
      }
    }
    config.loader = Proxied
  }
  return config as ConstructorParameters<typeof import('hls.js').default>[0]
}

const BUFFER_CACHE_LIMIT = 1
// A finished minute of stereo float audio is ~10 MB, so the count limit alone lets the cache
// hold a hundred megabytes. Keep the byte budget explicit.
const BUFFER_CACHE_BYTES = 40 * 1024 * 1024

/** The store overrides this with the user's setting; it is also the fallback before settings load. */
export const DEFAULT_CROSSFADE = 1.2

export type EngineState = 'idle' | 'loading' | 'ready'

type Voice = {
 gain: GainNode
 element: HTMLAudioElement | null
 elementSource: MediaElementAudioSourceNode | null
 bufferSource: AudioBufferSourceNode | null
 hls: { destroy: () => void; loadSource: (url: string) => void; attachMedia: (el: HTMLMediaElement) => void } | null
 timer?: number
}

class AudioEngine {
  private ctx: AudioContext | null = null
  private preamp: GainNode | null = null
  private master: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private filters: BiquadFilterNode[] = []
  /** Whether the current routing already skips the EQ chain (all bands flat). */
  private eqBypassed = false
  private bufferSource: AudioBufferSourceNode | null = null
  private element: HTMLAudioElement | null = null
  private elementSource: MediaElementAudioSourceNode | null = null
  private hls: { destroy: () => void; loadSource: (url: string) => void; attachMedia: (el: HTMLMediaElement) => void } | null = null
 private activeGain: GainNode | null = null
 private retiring = new Set<Voice>()
  private cache = new Map<string, AudioBuffer>()
  private cacheBytes = 0
  private startedAt = 0
  private offset = 0
  private duration = 0
  private playing = false
 // Last position seen by watching() and when it last moved, both in ms of wall clock.
 private lastPosition = 0
 private lastAdvance = 0
  private volume = 0.8
// 1 is the album speed. Only the buffer clock below needs it: an <audio> element already
// reports its position in source seconds.
private rate = 1
  private eqGains: number[] = EQ_BANDS.map(() => 0)
  private freqData: Uint8Array | null = null
  private timeData: Uint8Array | null = null
  private pending: Promise<void> | null = null
  // Every start gets a ticket. A slow stream, an HLS manifest or a pending play() from the previous
  // track must never attach itself to the mixer after a newer track took over — that is exactly
  // how two songs ended up playing at once.
  private run = 0
  onEnded: (() => void) | null = null
  onPlayStateChange: ((playing: boolean) => void) | null = null

  ensureContext(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume()
      return this.ctx
    }
    // 'playback' asks for a bigger buffer: fewer audio callbacks per second for the same sound,
    // which matters on a machine that has to synthesise and mix everything on the CPU.
    const ctx = new AudioContext({ latencyHint: 'playback', sampleRate: 44100 })
    this.ctx = ctx

    this.preamp = ctx.createGain()
    this.preamp.gain.value = 1
    this.master = ctx.createGain()
    this.master.gain.value = this.volume
    this.analyser = ctx.createAnalyser()
    // The visualiser folds the spectrum into about twenty groups, so a 2048-point FFT is plenty:
    // the analyser runs on every drawn frame, and it was throwing away three quarters of the detail.
    // 512 frequency bins already cover a 96-spoke visualiser; 2048-point transforms were
// doing twice the maths for detail no canvas here can show.
this.analyser.fftSize = 1024
    this.analyser.smoothingTimeConstant = 0.82
    this.analyser.minDecibels = -96
    this.analyser.maxDecibels = -12

    this.filters = EQ_BANDS.map((freq, index) => {
      const filter = ctx.createBiquadFilter()
      filter.type = index === 0 ? 'lowshelf' : index === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'
      filter.frequency.value = freq
      filter.Q.value = 1.05
      filter.gain.value = this.eqGains[index] ?? 0
      return filter
    })
    this.eqBypassed = this.flat()
    this.route()
    this.analyser.connect(this.master)
    this.master.connect(ctx.destination)

    this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount))
    this.timeData = new Uint8Array(new ArrayBuffer(this.analyser.fftSize))
    return ctx
  }

  setVolume(value: number) {
    this.volume = Math.max(0, Math.min(1, value))
    if (this.master && this.ctx) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime)
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02)
    }
  }

  setPlaybackRate(value: number) {
 const rate = Math.max(0.5, Math.min(2, value))
 // A buffer source has no readable clock: its position is offset + elapsed * rate. Re-anchor
 // before the rate changes, otherwise the elapsed part would be multiplied by the new value.
 if (this.playing && this.bufferSource && this.ctx) {
 this.offset = this.position()
 this.startedAt = this.ctx.currentTime
 }
 this.rate = rate
 if (this.element) this.element.playbackRate = rate
 if (this.bufferSource) this.bufferSource.playbackRate.value = rate
 }

 setBand(index: number, db: number) {
    this.eqGains[index] = db
    const filter = this.filters[index]
    if (filter && this.ctx) filter.gain.setTargetAtTime(db, this.ctx.currentTime, 0.03)
    this.syncRouting()
  }

  private flat(): boolean {
    return this.eqGains.every((db) => Math.abs(db) < 0.01)
  }

  /**
   * Ten biquads run on every sample even when they are all set to zero decibels, which is how the
   * equaliser is left most of the time. Flat settings now wire the preamp straight into the
   * analyser; the chain comes back the moment a band is moved away from zero.
   */
  private syncRouting() {
    const flat = this.flat()
    if (flat === this.eqBypassed) return
    this.eqBypassed = flat
    this.route()
  }

  private route() {
    if (!this.preamp || !this.analyser) return
    this.preamp.disconnect()
    for (const filter of this.filters) filter.disconnect()
    if (this.eqBypassed) {
      this.preamp.connect(this.analyser)
      return
    }
    let node: AudioNode = this.preamp
    for (const filter of this.filters) {
      node.connect(filter)
      node = filter
    }
    node.connect(this.analyser)
  }

  setBands(gains: number[]) {
    gains.forEach((db, index) => this.setBand(index, db))
  }

  setPreamp(db: number) {
    this.preamp?.gain.setTargetAtTime(Math.pow(10, db / 20), this.ctx?.currentTime ?? 0, 0.05)
  }

  // The track is synthesised on the fly, so the wait before the first note is real user-facing time.
  // Memory first, then the saved copy on disk, then the synthesiser; user-timing marks keep the
  // three apart in DevTools instead of guessing from the clock.
  private async bufferFor(track: Track): Promise<AudioBuffer> {
    const memo = this.cache.get(track.id)
    if (memo) return memo
    const started = performance.now()
    const restored = await readCachedAudio(track.id, this.ensureContext())
    if (restored) {
      this.remember(track, restored)
      performance.measure('leafy:audio-restored', { start: started, end: performance.now() })
      return restored
    }
    const buffer = await renderTrackAudio(track)
    performance.measure('leafy:render-track', { start: started, end: performance.now() })
    this.remember(track, buffer)
    scheduleCacheWrite(track.id, buffer)
    return buffer
  }

  /** Ramps the output down and leaves it silent; the caller pauses. Volume is restored on the next start. */
  async fadeOut(seconds: number): Promise<void> {
    const ctx = this.ctx
    if (!ctx || !this.master) return
    const span = Math.max(0.3, seconds)
    const gain = this.master.gain
    gain.cancelScheduledValues(ctx.currentTime)
    gain.setValueAtTime(Math.max(0.0001, gain.value), ctx.currentTime)
    gain.linearRampToValueAtTime(0.0001, ctx.currentTime + span)
    await new Promise<void>((resolve) => { window.setTimeout(resolve, span * 1000) })
  }

  private remember(track: Track, buffer: AudioBuffer) {
    if (this.cache.has(track.id)) return
    this.cache.set(track.id, buffer)
    this.cacheBytes += buffer.length * buffer.numberOfChannels * 4
    while (this.cache.size > BUFFER_CACHE_LIMIT || (this.cacheBytes > BUFFER_CACHE_BYTES && this.cache.size > 1)) {
      const first = this.cache.keys().next().value
      if (first === undefined) break
      const dropped = this.cache.get(first)
      this.cache.delete(first)
      if (dropped) this.cacheBytes -= dropped.length * dropped.numberOfChannels * 4
    }
  }

 async prepare(track: Track): Promise<number> {
 // Preparing is not starting: the old voice may still be on air during a crossfade, so its
 // duration must stay untouched until the new source is actually adopted.
 this.ensureContext()
 if (track.previewUrl) return track.duration
 // Only the fictional Leafy Lab catalogue is generated on the fly. A real song with no stream
 // has to fail loudly: synthesising it played a stray "classic" melody instead of the track.
 if (track.source !== 'leefy') throw new Error('no stream for ' + track.id)
 const buffer = await this.bufferFor(track)
 return buffer.duration
 }

 private snapshotVoice(): Voice | null {
 if (!this.activeGain) return null
 return {
 gain: this.activeGain,
 element: this.element,
 elementSource: this.elementSource,
 bufferSource: this.bufferSource,
 hls: this.hls,
 }
 }

 private clearActiveRefs() {
 this.activeGain = null
 this.element = null
 this.elementSource = null
 this.bufferSource = null
 this.hls = null
 }

 private disposeVoice(voice: Voice) {
 if (voice.timer) window.clearTimeout(voice.timer)
 if (voice.bufferSource) {
 voice.bufferSource.onended = null
 try { voice.bufferSource.stop() } catch { /* already stopped */ }
 voice.bufferSource.disconnect()
 }
 if (voice.hls) {
 try { voice.hls.destroy() } catch { /* already destroyed */ }
 }
 if (voice.element) {
 voice.element.onended = null
 voice.element.pause()
 voice.element.removeAttribute('src')
 try { voice.element.load() } catch { /* noop */ }
 }
 voice.elementSource?.disconnect()
 voice.gain.disconnect()
 this.retiring.delete(voice)
 }

 private disposeActive() {
 const voice = this.snapshotVoice()
 this.clearActiveRefs()
 if (voice) this.disposeVoice(voice)
 }

 /** Fades the current voice out while the new one fades in, so a skip never clicks or cuts. */
 private retireActive(seconds: number) {
 const voice = this.snapshotVoice()
 if (!voice || !this.ctx) {
 this.disposeActive()
 return
 }
 if (seconds <= 0) {
 this.disposeActive()
 return
 }
 if (voice.element) voice.element.onended = null
 if (voice.bufferSource) voice.bufferSource.onended = null
 const current = Math.max(0.0001, voice.gain.gain.value)
 // Equal-power curves: the old voice falls on a cosine and the new one rises on a sine over the
 // same span, so their summed power stays around one instead of briefly doubling the loudness.
 this.fadeCurve(voice.gain, current, 0.0001, seconds, 'cos')
 voice.timer = window.setTimeout(() => this.disposeVoice(voice), (seconds + 0.12) * 1000)
 this.retiring.add(voice)
 this.clearActiveRefs()
 }

 private fadeCurve(gain: GainNode, from: number, to: number, seconds: number, shape: 'cos' | 'sin' | 'linear') {
 if (!this.ctx) return
 const param = gain.gain
 const now = this.ctx.currentTime
 const span = Math.max(0.02, seconds)
 const start = Math.max(0.0001, from)
 try {
 if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now)
 else param.cancelScheduledValues(now)
 } catch { param.cancelScheduledValues(now) }
 if (span <= 0.03) {
 param.setValueAtTime(start, now)
 param.linearRampToValueAtTime(Math.max(0.0001, to), now + span)
 return
 }
 const steps = 64
 const curve = new Float32Array(steps)
 for (let i = 0; i < steps; i += 1) {
 const t = i / (steps - 1)
 const eased = shape === 'cos' ? Math.cos((t * Math.PI) / 2) : shape === 'sin' ? Math.sin((t * Math.PI) / 2) : t
 curve[i] = Math.max(0.0001, from + (to - from) * eased)
 }
 param.setValueAtTime(start, now)
 param.setValueCurveAtTime(curve, now, span)
 }

 private fadeIn(gain: GainNode, seconds: number, equalPower = false) {
 this.fadeCurve(gain, 0.0001, 1, seconds, equalPower ? 'sin' : 'linear')
 }

 stop() {
 this.run += 1
 this.playing = false
 this.offset = 0
 this.disposeActive()
 for (const voice of [...this.retiring]) this.disposeVoice(voice)
 this.onPlayStateChange?.(false)
 }

 // The default crossfade is the app's own setting (see the store); 0 means the voices never overlap.
async start(track: Track, from = 0, crossfade = DEFAULT_CROSSFADE) {
 const run = ++this.run
 const ctx = this.ensureContext()
 this.setVolume(this.volume)
 const gain = ctx.createGain()
 gain.gain.value = 0
 gain.connect(this.preamp as GainNode)
 let audio: HTMLAudioElement | null = null
 let elementSource: MediaElementAudioSourceNode | null = null
 let hlsInstance: import('hls.js').default | null = null
 const drop = () => {
 if (hlsInstance) { try { hlsInstance.destroy() } catch { /* noop */ } }
 if (elementSource) { try { elementSource.disconnect() } catch { /* noop */ } }
 if (audio) {
 audio.onended = null
 audio.pause()
 audio.removeAttribute('src')
 try { audio.load() } catch { /* noop */ }
 }
 try { gain.disconnect() } catch { /* noop */ }
 }

 if (track.previewUrl) {
 audio = new Audio()
 audio.crossOrigin = 'anonymous'
 audio.loop = false
 audio.preload = 'auto'
 audio.playbackRate = this.rate
 // Chromium keeps pitch by default, but an explicit flag survives a future default change.
 audio.preservesPitch = true
 if (track.hls) {
 const mod = await import('hls.js').catch((error) => { drop(); throw error })
 if (run !== this.run) { drop(); return 0 }
 const Hls = mod.default
 if (Hls.isSupported()) {
 const instance = new Hls(proxiedHlsConfig(Hls))
 hlsInstance = instance
 await new Promise<void>((resolve, reject) => {
 const timer = window.setTimeout(() => reject(new Error('hls timeout')), 6000)
 instance.on(Hls.Events.MANIFEST_PARSED, () => { window.clearTimeout(timer); resolve() })
 instance.on(Hls.Events.ERROR, (_event: unknown, data: { fatal?: boolean; details?: string }) => {
 if (data?.fatal) { window.clearTimeout(timer); reject(new Error(data.details ?? 'hls error')) }
 })
 instance.loadSource(track.previewUrl as string)
 instance.attachMedia(audio as HTMLAudioElement)
 })
 if (run !== this.run) { drop(); return 0 }
 } else {
 audio.src = track.previewUrl
 }
 } else {
 audio.src = track.previewUrl
 }
 if (run !== this.run) { drop(); return 0 }
 elementSource = ctx.createMediaElementSource(audio)
 elementSource.connect(gain)
 audio.currentTime = 0
 this.lastPosition = 0
 this.lastAdvance = performance.now()
 audio.onended = () => {
 if (this.element === audio) {
 this.onEnded?.()
 this.suspendWhenIdle()
 }
 }
 // A proxy that never answers leaves play() pending forever: the player bar then says
 // "preparing sound" while nothing is audible. Fail after 20 s so the state can settle.
 let startTimer = 0
 try {
 await Promise.race([
 audio.play(),
 new Promise<never>((_, reject) => {
 const startLimit = track.hls ? (track.source === 'youtube' ? 7000 : 9000) : 8000
 startTimer = window.setTimeout(() => reject(new Error('audio start timeout')), startLimit)
 }),
 ])
 } catch (error) {
 window.clearTimeout(startTimer)
 drop()
 throw error
 }
 window.clearTimeout(startTimer)
 // Another track was picked while this one was buffering: drop it instead of layering it.
 if (run !== this.run) { drop(); return 0 }
 const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.duration
 this.retireActive(crossfade)
 this.activeGain = gain
 this.element = audio
 this.elementSource = elementSource
 this.hls = hlsInstance
 this.duration = duration
 this.offset = from
 this.startedAt = ctx.currentTime
 this.fadeIn(gain, crossfade > 0 ? crossfade : 0.02, crossfade > 0)
 this.playing = true
 this.onPlayStateChange?.(true)
 return duration
 }

 if (track.source !== 'leefy') { drop(); throw new Error('no stream for ' + track.id) }
 let buffer: AudioBuffer
 try {
 buffer = await this.bufferFor(track)
 } catch (error) {
 drop()
 throw error
 }
 if (run !== this.run) { drop(); return 0 }
 const source = ctx.createBufferSource()
 source.buffer = buffer
 source.loop = false
 source.playbackRate.value = this.rate
 source.connect(gain)
 source.onended = () => {
 if (this.bufferSource === source && this.playing) {
 this.onEnded?.()
 this.suspendWhenIdle()
 }
 }
 try {
 source.start(0, from % buffer.duration)
 } catch (error) {
 source.disconnect()
 drop()
 throw error
 }
 this.retireActive(crossfade)
 this.activeGain = gain
 this.bufferSource = source
 this.duration = buffer.duration
 this.offset = from
 this.startedAt = ctx.currentTime
 this.fadeIn(gain, crossfade > 0 ? crossfade : 0.02, crossfade > 0)
 this.playing = true
 this.onPlayStateChange?.(true)
 return this.duration
 }

 /**
  * play() can resolve before the first sample reaches the output. A stalled SoundCloud HLS
  * segment would then leave the bar claiming to play while the clock stays at 0:00 forever.
  * Give the source a few seconds to move, so the caller can try the next candidate.
  */
 waitStarted(limit = 6000): Promise<boolean> {
  const audio = this.element
  if (!audio) return Promise.resolve(true)
  if (audio.currentTime > 0.1) return Promise.resolve(true)
  return new Promise((resolve) => {
   let settled = false
   let timer = 0
   const cleanup = () => {
    window.clearTimeout(timer)
    audio.removeEventListener('timeupdate', check)
    audio.removeEventListener('playing', check)
    audio.removeEventListener('error', check)
   }
   const finish = (started: boolean) => {
    if (settled) return
    settled = true
    cleanup()
    resolve(started)
   }
   const check = () => {
    if (audio.currentTime > 0.1) finish(true)
    else if (audio.error || audio.paused) finish(false)
   }
   audio.addEventListener('timeupdate', check)
   audio.addEventListener('playing', check)
   audio.addEventListener('error', check)
   timer = window.setTimeout(() => finish(false), limit)
  })
 }

 pause() {
 if (!this.playing) return
 if (this.element) this.element.pause()
 if (this.bufferSource && this.ctx) {
 this.offset = this.position()
 this.bufferSource.onended = null
 try { this.bufferSource.stop() } catch { /* noop */ }
 this.bufferSource.disconnect()
 this.bufferSource = null
 }
 for (const voice of [...this.retiring]) this.disposeVoice(voice)
 this.playing = false
 this.onPlayStateChange?.(false)
 this.suspendContext()
 }

 // A paused player has nothing to render, but an "on" AudioContext keeps the audio thread busy at
 // 44.1 kHz for a silent graph: ten biquads and the analyser still run every quantum. Suspending
 // hands that whole thread back between songs, and every start resumes it through ensureContext().
 // The queue may hand the next track over within a frame, so give it a moment before sleeping.
 private suspendWhenIdle() {
 window.setTimeout(() => { if (!this.playing) this.suspendContext() }, 1200)
 }

 private suspendContext() {
 const ctx = this.ctx
 if (!ctx || ctx.state !== 'running') return
 void ctx.suspend().catch(() => undefined)
 }

 /** Puts the player at a saved spot without touching audio: no graph, no render until someone presses play. */
 restorePoint(seconds: number, duration: number) {
 this.duration = duration
 this.offset = Math.max(0, Math.min(seconds, duration))
 this.playing = false
 }

 async resume(track: Track, crossfade = DEFAULT_CROSSFADE) {
 if (this.playing) return
 this.ensureContext()
 this.setVolume(this.volume)
 if (this.element) {
 await this.element.play()
 this.playing = true
 this.onPlayStateChange?.(true)
 return
 }
 await this.start(track, this.offset, crossfade)
 }

 seek(track: Track, seconds: number) {
 // Seeking to the very end must finish the track, not wrap a generated buffer back to 0.
 const target = Math.max(0, Math.min(seconds, Math.max(0, this.duration - 0.05)))
 if (this.element) {
 this.element.currentTime = target
 this.offset = target
 return
 }
 if (this.playing) void this.start(track, target, 0).catch(() => undefined)
 else this.offset = target
 }

 position(): number {
 if (this.element) return this.element.currentTime
 if (!this.ctx || !this.playing || this.duration === 0) return this.offset
 const raw = this.offset + (this.ctx.currentTime - this.startedAt) * this.rate
 return this.duration > 0 ? Math.min(raw, this.duration) : raw
 }

 getDuration(): number {
    return this.duration
  }

// A stream that freezes exactly on its last sample never fires "ended": the element keeps
// reporting playing while the clock stands still. This counts the silence in real time.
silentFor(): number {
 if (!this.element || !this.playing) return 0
 return (performance.now() - this.lastAdvance) / 1000
}

// Cheap liveness probe for the player bar, called four times a second.
watching(): boolean {
 const element = this.element
 if (!element || !this.playing) {
 this.lastPosition = element?.currentTime ?? 0
 this.lastAdvance = performance.now()
 return false
 }
 const now = element.currentTime
 if (now > this.lastPosition + 0.01 || now < this.lastPosition - 0.5) {
 this.lastPosition = now
 this.lastAdvance = performance.now()
 }
 return true
}

  isPlaying(): boolean {
    return this.playing
  }

  spectrum(): Uint8Array | null {
    if (!this.analyser || !this.freqData) return null
    this.analyser.getByteFrequencyData(this.freqData)
    return this.freqData
  }

  waveform(): Uint8Array | null {
    if (!this.analyser || !this.timeData) return null
    this.analyser.getByteTimeDomainData(this.timeData)
    return this.timeData
  }

  level(): number {
    const data = this.waveform()
    if (!data) return 0
    let sum = 0
    for (let i = 0; i < data.length; i += 4) {
      const v = (data[i] - 128) / 128
      sum += v * v
    }
    return Math.min(1, Math.sqrt(sum / (data.length / 4)) * 2.4)
  }

  async decodePreview(url: string): Promise<AudioBuffer | null> {
    const ctx = this.ensureContext()
    try {
      const res = await fetch(url)
      const data = await res.arrayBuffer()
      return await ctx.decodeAudioData(data)
    } catch {
      return null
    }
  }
}

export const engine = new AudioEngine()

// SoundCloud serves HLS, so the first play has to download hls.js before it can start. Warm the
// chunk as soon as the first frame is on screen: a 1.5 s timer used to miss a quick click, and the
// listener then waited for the download instead of for the song.
if (typeof window !== 'undefined') {
  const warm = () => { void import('hls.js').catch(() => undefined) }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => globalThis.setTimeout(warm, 200))
  else globalThis.setTimeout(warm, 400)
}
