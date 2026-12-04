import type { Track } from '../data/types'
import { buildId3Tag, buildVorbisComment, encodeWav, withMp3Tags, withOggTags, type Artwork } from './tags'

export type DownloadFormat = 'mp3' | 'ogg' | 'wav' | 'original'

export type EncodedAudio = { bytes: Uint8Array; mime: string; extension: string }

const MP3_BITRATES = [128, 160, 192, 256, 320]
const OGG_QUALITY: Record<number, number> = { 96: 2, 128: 4, 160: 6, 192: 7, 224: 9, 256: 10 }

function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * MP3 and OGG are encoded by the reference LAME/Vorbis code compiled to WebAssembly. The
 * renderer already has the decoded AudioBuffer, so no external ffmpeg binary is needed.
 */
export async function encodeAudioBuffer(
  buffer: AudioBuffer,
  format: Exclude<DownloadFormat, 'original'>,
  bitrate: number,
  track: Track,
  art: Artwork | undefined,
  onProgress: (value: number) => void,
): Promise<EncodedAudio> {
  if (format === 'wav') {
    onProgress(0.55)
    const bytes = encodeWav(buffer, track, art)
    onProgress(1)
    return { bytes, mime: 'audio/wav', extension: 'wav' }
  }
  const channels = Math.min(2, buffer.numberOfChannels)
  const left = buffer.getChannelData(0)
  const right = channels > 1 ? buffer.getChannelData(1) : undefined
  const module = await import('wasm-media-encoders')
  const encoder = format === 'mp3' ? await module.createMp3Encoder() : await module.createOggEncoder()
  if (format === 'mp3') {
    encoder.configure({ sampleRate: buffer.sampleRate, channels: channels as 1 | 2, bitrate: (MP3_BITRATES.includes(bitrate) ? bitrate : 320) as 128 })
  } else {
    encoder.configure({ sampleRate: buffer.sampleRate, channels: channels as 1 | 2, vbrQuality: OGG_QUALITY[bitrate] ?? 6 })
  }
  const chunks: Uint8Array[] = []
  let written = 0
  const total = buffer.length
  for (let at = 0; at < total; at += 1152) {
    const end = Math.min(total, at + 1152)
    const l = left.subarray(at, end)
    const r = right?.subarray(at, end)
    const data = encoder.encode(r ? [l, r] : [l])
    if (data.length) chunks.push(data.slice())
    written = end
    if ((at / 1152) % 32 === 0) {
      onProgress(0.1 + (written / total) * 0.8)
      if ((at / 1152) % 256 === 0) await nextFrame()
    }
  }
  const tail = encoder.finalize()
  if (tail.length) chunks.push(tail.slice())
  const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const raw = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.length }
  onProgress(0.94)
  if (format === 'mp3') {
    return { bytes: withMp3Tags(raw, buildId3Tag(track, art)), mime: 'audio/mpeg', extension: 'mp3' }
  }
  return { bytes: withOggTags(raw, buildVorbisComment(track, art)), mime: 'audio/ogg', extension: 'ogg' }
}
