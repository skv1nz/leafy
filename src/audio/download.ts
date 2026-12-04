import type { Track } from '../data/types'
import { resolveDownloadStream, type StreamCredentials } from '../data/streams'
import { mediaProxyUrl } from '../lib/media'
import { renderTrackAudio } from './synth'
import { buildId3Tag, buildVorbisComment, downloadFileName, encodeWav, extensionForMime, fetchArtwork, withMp3Tags, withOggTags, type Artwork } from './tags'
import { encodeAudioBuffer, type DownloadFormat } from './encode'
export type { DownloadFormat } from './encode'
import { getCachedRecord, isCached, putCachedRecord, trimAutomaticCache } from './offline'

export type DownloadOptions = { format: DownloadFormat; bitrate: number; cover: boolean }
export type DownloadStage = 'resolve' | 'download' | 'decode' | 'encode' | 'save'
export type DownloadProgress = { stage: DownloadStage; value: number }

export type DownloadResult = {
  bytes: Uint8Array
  mime: string
  extension: string
  sourceBlob?: Blob
  sourceMime?: string
  previewOnly: boolean
  metadataEmbedded: boolean
  sourceLabel: string
}

export class DownloadError extends Error {
  code: 'no-stream' | 'network' | 'decode' | 'empty' | 'quota'
  constructor(code: DownloadError['code'], message: string) {
    super(message)
    this.name = 'DownloadError'
    this.code = code
  }
}

const MAX_AUDIO_BYTES = 160 * 1024 * 1024
/** A proxied URL keeps the original inside its query; segment links resolve against that. */
function originalUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.searchParams.get('u') || url
  } catch {
    return url
  }
}

function proxied(url: string): string {
  if (!/^https?:/i.test(url)) return url
  return mediaProxyUrl(url) || url
}

function hlsLines(text: string): { map?: string; segments: string[] } {
  let map: string | undefined
  const segments: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const mapMatch = line.match(/^#EXT-X-MAP:URI="([^"]+)"/i)
    if (mapMatch) map = mapMatch[1]
    else if (!line.startsWith('#')) segments.push(line)
  }
  return { map, segments }
}

/**
 * SoundCloud now serves most uploads as fMP4 HLS. Downloading means fetching the init segment and
 * every media segment, then handing the concatenated file to decodeAudioData: Chromium parses the
 * fragmented MP4, so no ffmpeg binary and no GPL tooling is needed.
 */
async function fetchHlsAudio(url: string, onProgress: (value: number) => void, signal?: AbortSignal): Promise<{ blob: Blob; mime: string }> {
  const base = originalUrl(url)
  const response = await fetch(url, { signal })
  if (!response.ok) throw new DownloadError('network', 'HTTP ' + response.status)
  const playlist = await response.text()
  if (!playlist.includes('#EXTM3U')) throw new DownloadError('network', 'Source did not return an HLS playlist')
  const { map, segments } = hlsLines(playlist)
  if (!segments.length) throw new DownloadError('empty', 'HLS playlist has no segments')
  const parts: Uint8Array[] = []
  const offset = map ? 1 : 0
  let received = 0
  const load = async (reference: string) => {
    const absolute = new URL(reference, base).toString()
    const part = await fetch(proxied(absolute), { signal })
    if (!part.ok) throw new DownloadError('network', 'HTTP ' + part.status)
    const bytes = new Uint8Array(await part.arrayBuffer())
    received += bytes.length
    if (received > MAX_AUDIO_BYTES) throw new DownloadError('network', 'Audio file is too large')
    return bytes
  }
  if (map) parts.push(await load(map))
  const total = segments.length + offset
  let done = offset
  onProgress(done / total)
  let next = 0
  const workers = Array.from({ length: Math.min(4, segments.length) }, async () => {
    while (true) {
      const index = next++
      if (index >= segments.length) return
      // Slots, not push: four workers finish out of order and the MP4 must stay in order.
      parts[offset + index] = await load(segments[index])
      done += 1
      onProgress(done / total)
    }
  })
  await Promise.all(workers)
  if (!received) throw new DownloadError('empty', 'HLS returned empty audio')
  return { blob: new Blob(parts as BlobPart[], { type: 'audio/mp4' }), mime: 'audio/mp4' }
}

export async function fetchAudioBytes(url: string, onProgress?: (value: number) => void, signal?: AbortSignal): Promise<{ blob: Blob; mime: string }> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new DownloadError('network', 'HTTP ' + response.status)
  const declared = (response.headers.get('content-type') || '').toLowerCase()
  if (declared.includes('text/html') || declared.includes('application/json')) throw new DownloadError('network', 'Source returned a page instead of audio')
  const total = Number(response.headers.get('content-length') || 0)
  const chunks: Uint8Array[] = []
  let received = 0
  if (response.body) {
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value?.length) continue
      received += value.length
      if (received > MAX_AUDIO_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new DownloadError('network', 'Audio file is too large')
      }
      chunks.push(value)
      if (onProgress) onProgress(total ? Math.min(1, received / total) : 0.45)
    }
  } else {
    const all = new Uint8Array(await response.arrayBuffer())
    chunks.push(all)
    received = all.length
    onProgress?.(1)
  }
  if (!received) throw new DownloadError('empty', 'Source returned empty audio')
  const blob = new Blob(chunks as BlobPart[], { type: declared || 'application/octet-stream' })
  return { blob, mime: declared || blob.type || 'application/octet-stream' }
}

async function getSource(track: Track, credentials: StreamCredentials, onProgress: (value: number) => void, signal?: AbortSignal): Promise<{ blob: Blob; mime: string; candidate: Track; previewOnly: boolean; sourceBlob?: Blob }> {
  if (track.source === 'leefy') {
    onProgress(0.15)
    const buffer = await renderTrackAudio(track)
    const wav = encodeWav(buffer, track)
    return { blob: new Blob([wav as BlobPart], { type: 'audio/wav' }), mime: 'audio/wav', candidate: track, previewOnly: false }
  }
  const cached = await getCachedRecord(track.id).catch(() => undefined)
  if (cached?.blob?.size) {
    onProgress(0.55)
    return { blob: cached.blob, mime: cached.mime || cached.blob.type, candidate: track, previewOnly: false }
  }
  const candidate = await resolveDownloadStream(track, credentials)
  if (!candidate?.previewUrl) throw new DownloadError('no-stream', 'No downloadable audio stream')
  if (candidate.previewUrl.startsWith('blob:')) {
    const more = await getCachedRecord(track.id).catch(() => undefined)
    if (more?.blob) return { blob: more.blob, mime: more.mime || more.blob.type, candidate: track, previewOnly: false }
  }
  onProgress(0.08)
  const fetched = candidate.hls
    ? await fetchHlsAudio(candidate.previewUrl, (value) => onProgress(0.08 + value * 0.5), signal)
    : await fetchAudioBytes(candidate.previewUrl, (value) => onProgress(0.08 + value * 0.5), signal)
  const previewOnly = ['itunes', 'spotify', 'yandex'].includes(candidate.source)
  return { blob: fetched.blob, mime: fetched.mime, candidate, previewOnly, sourceBlob: fetched.blob }
}

async function decodeBlob(blob: Blob): Promise<AudioBuffer> {
  const context = new AudioContext()
  try {
    const data = await blob.arrayBuffer()
    return await context.decodeAudioData(data)
  } finally {
    void context.close().catch(() => undefined)
  }
}

export async function prepareDownload(
  track: Track,
  credentials: StreamCredentials,
  options: DownloadOptions,
  onProgress: (progress: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<DownloadResult> {
  onProgress({ stage: 'resolve', value: 0.02 })
  const source = await getSource(track, credentials, (value) => onProgress({ stage: 'resolve', value: 0.02 + value * 0.43 }), signal)
  onProgress({ stage: 'decode', value: 0.52 })
  const sourceMime = source.mime || source.blob.type || 'audio/mpeg'
  const sourceExtension = extensionForMime(sourceMime)
  let art: Artwork | undefined
  if (options.cover) {
    art = await fetchArtwork(track).catch(() => undefined)
  }
  if (options.format === 'original') {
    const bytes = new Uint8Array(await source.blob.arrayBuffer())
    if (sourceExtension === 'mp3') {
      return { bytes: withMp3Tags(bytes, buildId3Tag(track, art)), mime: 'audio/mpeg', extension: 'mp3', sourceBlob: source.sourceBlob, sourceMime, previewOnly: source.previewOnly, metadataEmbedded: true, sourceLabel: source.candidate.source }
    }
    if (sourceExtension === 'ogg') {
      return { bytes: withOggTags(bytes, buildVorbisComment(track, art)), mime: 'audio/ogg', extension: 'ogg', sourceBlob: source.sourceBlob, sourceMime, previewOnly: source.previewOnly, metadataEmbedded: true, sourceLabel: source.candidate.source }
    }
    if (sourceExtension === 'wav') {
      const buffer = await decodeBlob(source.blob)
      return { bytes: encodeWav(buffer, track, art), mime: 'audio/wav', extension: 'wav', sourceBlob: source.sourceBlob, sourceMime, previewOnly: source.previewOnly, metadataEmbedded: true, sourceLabel: source.candidate.source }
    }
    return { bytes, mime: sourceMime, extension: sourceExtension, sourceBlob: source.sourceBlob, sourceMime, previewOnly: source.previewOnly, metadataEmbedded: false, sourceLabel: source.candidate.source }
  }
  const buffer = await decodeBlob(source.blob)
  const previewOnly = source.previewOnly || (track.duration > 0 && buffer.duration > 0 && buffer.duration < track.duration * 0.75)
  onProgress({ stage: 'encode', value: 0.56 })
  const encoded = await encodeAudioBuffer(buffer, options.format, options.bitrate, track, art, (value) => onProgress({ stage: 'encode', value: 0.56 + value * 0.4 }))
  return {
    bytes: encoded.bytes,
    mime: encoded.mime,
    extension: encoded.extension,
    sourceBlob: source.sourceBlob,
    sourceMime,
    previewOnly,
    metadataEmbedded: true,
    sourceLabel: source.candidate.source,
  }
}

export async function prepareSourceForCache(
  track: Track,
  credentials: StreamCredentials,
  onProgress: (value: number) => void,
  signal?: AbortSignal,
): Promise<{ blob: Blob; mime: string; previewOnly: boolean }> {
  const source = await getSource(track, credentials, onProgress, signal)
  return { blob: source.blob, mime: source.mime, previewOnly: source.previewOnly }
}

export async function saveDownload(result: DownloadResult, name: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }> {
  const bridge = window.leefy?.saveFile
  if (bridge) {
    return bridge({ name, mime: result.mime, data: result.bytes })
  }
  const blob = new Blob([result.bytes as BlobPart], { type: result.mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  return { ok: true }
}

export function downloadName(track: Track, extension: string): string {
  return downloadFileName(track, extension)
}

/** Auto-cache a finished playback in the background, without delaying the next song. */
export function scheduleAutoCache(track: Track, url: string, maxBytes: number, hls = false): void {
  if (!url || url.startsWith('blob:') || track.source === 'leefy' || !navigator.onLine) return
  if (['itunes', 'spotify', 'yandex'].includes(track.source)) return
  // A download that starts while the player is still filling its buffer competes with playback.
  // Give the current track a few seconds of clean network, then cache it in the background.
  const task = async () => {
    if (!navigator.onLine || await isCached(track.id)) return
    const fetched = hls
      ? await fetchHlsAudio(url, () => undefined)
      : await fetchAudioBytes(url)
    if (fetched.blob.size > 90 * 1024 * 1024) return
    await putCachedRecord(track, fetched.blob, { mime: fetched.mime, pinned: false })
    await trimAutomaticCache(maxBytes)
  }
  setTimeout(() => { void task().catch(() => undefined) }, 4500)
}

export async function cacheDownloadedSource(track: Track, blob: Blob | undefined, mime: string | undefined): Promise<void> {
  if (!blob?.size || track.source === 'leefy') return
  if (await isCached(track.id)) return
  await putCachedRecord(track, blob, { mime: mime || blob.type, pinned: true })
}