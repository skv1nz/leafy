import type { Track } from '../data/types'
import { mediaProxyUrl } from '../lib/media'

export type Artwork = { bytes: Uint8Array; mime: string }

const encoder = new TextEncoder()

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

function ascii(value: string): Uint8Array {
  return new Uint8Array(Array.from(value, (char) => char.charCodeAt(0) & 0x7f))
}

function u32be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255])
}

function u32le(value: number): Uint8Array {
  return new Uint8Array([value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255])
}

function syncsafe(value: number): Uint8Array {
  return new Uint8Array([(value >>> 21) & 0x7f, (value >>> 14) & 0x7f, (value >>> 7) & 0x7f, value & 0x7f])
}

/** Base64 of a large cover without building one enormous JS string per byte. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let at = 0; at < bytes.length; at += step) {
    binary += String.fromCharCode(...bytes.subarray(at, at + step))
  }
  return btoa(binary)
}

export async function fetchArtwork(track: Track): Promise<Artwork | undefined> {
  if (!track.artworkUrl) return undefined
  const url = track.artworkUrl.startsWith('data:') ? track.artworkUrl : mediaProxyUrl(track.artworkUrl)
  if (!url) return undefined
  try {
    const response = await fetch(url, { cache: 'force-cache' })
    if (!response.ok) return undefined
    const blob = await response.blob()
    if (!blob.size || blob.size > 6 * 1024 * 1024) return undefined
    const declared = blob.type || response.headers.get('content-type') || ''
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const mime = imageMime(bytes, declared)
    if (!mime) return undefined
    return { bytes, mime }
  } catch {
    return undefined
  }
}

function imageMime(bytes: Uint8Array, declared: string): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp'
  if (/^image\//i.test(declared)) return declared.split(';')[0]
  return undefined
}

function textFrame(id: string, value: string): Uint8Array {
  const body = concat([new Uint8Array([3]), encoder.encode(value)])
  return concat([ascii(id), syncsafe(body.length), new Uint8Array([0, 0]), body])
}

function commentFrame(value: string): Uint8Array {
  const body = concat([new Uint8Array([3]), ascii('eng'), new Uint8Array([0]), encoder.encode(value)])
  return concat([ascii('COMM'), syncsafe(body.length), new Uint8Array([0, 0]), body])
}

function pictureFrame(art: Artwork): Uint8Array {
  const body = concat([
    new Uint8Array([3]),
    ascii(art.mime), new Uint8Array([0]),
    new Uint8Array([3]),
    new Uint8Array([0]),
    art.bytes,
  ])
  return concat([ascii('APIC'), syncsafe(body.length), new Uint8Array([0, 0]), body])
}

/** ID3v2.4, UTF-8 text, embedded cover: readable by Windows, VLC, foobar2000 and phones. */
export function buildId3Tag(track: Track, art?: Artwork): Uint8Array {
  const frames: Uint8Array[] = []
  if (track.title) frames.push(textFrame('TIT2', track.title))
  if (track.artist) frames.push(textFrame('TPE1', track.artist))
  if (track.album) frames.push(textFrame('TALB', track.album))
  if (track.genre) frames.push(textFrame('TCON', track.genre))
  if (track.year) frames.push(textFrame('TDRC', String(track.year)))
  if (track.artist) frames.push(textFrame('TPE2', track.artist))
  frames.push(textFrame('TSSE', 'Leafy'))
  frames.push(commentFrame('Downloaded with Leafy'))
  if (art) frames.push(pictureFrame(art))
  const body = concat(frames)
  const padding = new Uint8Array(512)
  const tag = concat([ascii('ID3'), new Uint8Array([4, 0, 0]), syncsafe(body.length + padding.length), body, padding])
  return tag
}

/** Replace an existing leading ID3 tag rather than stacking a second one. */
export function withMp3Tags(audio: Uint8Array, tag: Uint8Array): Uint8Array {
  let start = 0
  if (audio.length > 10 && audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33) {
    const size = ((audio[6] & 0x7f) << 21) | ((audio[7] & 0x7f) << 14) | ((audio[8] & 0x7f) << 7) | (audio[9] & 0x7f)
    start = Math.min(audio.length, 10 + size + (audio[5] & 0x10 ? 10 : 0))
  }
  return concat([tag, audio.subarray(start)])
}

function flacPicture(art: Artwork): Uint8Array {
  return concat([
    u32be(3),
    u32be(art.mime.length), ascii(art.mime),
    u32be(0),
    u32be(0), u32be(0), u32be(24), u32be(0),
    u32be(art.bytes.length), art.bytes,
  ])
}

export function buildVorbisComment(track: Track, art?: Artwork): Uint8Array {
  const vendor = encoder.encode('Leafy')
  const fields: string[] = []
  if (track.title) fields.push('TITLE=' + track.title)
  if (track.artist) fields.push('ARTIST=' + track.artist)
  if (track.album) fields.push('ALBUM=' + track.album)
  if (track.genre) fields.push('GENRE=' + track.genre)
  if (track.year) fields.push('DATE=' + track.year)
  fields.push('ENCODER=Leafy')
  if (art) fields.push('METADATA_BLOCK_PICTURE=' + bytesToBase64(flacPicture(art)))
  const comments = fields.map((field) => {
    const bytes = encoder.encode(field)
    return concat([u32le(bytes.length), bytes])
  })
  return concat([
    new Uint8Array([3]), ascii('vorbis'), u32le(vendor.length), vendor,
    u32le(comments.length), ...comments, new Uint8Array([1]),
  ])
}

type OggPage = {
  offset: number
  size: number
  headerType: number
  granule: bigint
  serial: number
  sequence: number
  segments: number[]
  payload: Uint8Array
}

const OGG_CRC = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index << 24
    for (let bit = 0; bit < 8; bit += 1) value = (value & 0x80000000) ? ((value << 1) ^ 0x04c11db7) : (value << 1)
    table[index] = value >>> 0
  }
  return table
})()

function oggCrc(bytes: Uint8Array): number {
  let crc = 0
  for (const byte of bytes) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) ^ byte) & 0xff]) >>> 0
  return crc >>> 0
}

function parseOggPages(bytes: Uint8Array): OggPage[] {
  const pages: OggPage[] = []
  let offset = 0
  while (offset + 27 <= bytes.length) {
    if (!(bytes[offset] === 0x4f && bytes[offset + 1] === 0x67 && bytes[offset + 2] === 0x67 && bytes[offset + 3] === 0x53)) break
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 27)
    const count = bytes[offset + 26]
    const segments = Array.from(bytes.subarray(offset + 27, offset + 27 + count))
    const payloadLength = segments.reduce((sum, value) => sum + value, 0)
    const size = 27 + count + payloadLength
    if (offset + size > bytes.length) break
    pages.push({
      offset,
      size,
      headerType: bytes[offset + 5],
      granule: view.getBigUint64(6, true),
      serial: view.getUint32(14, true),
      sequence: view.getUint32(18, true),
      segments,
      payload: bytes.subarray(offset + 27 + count, offset + 27 + count + payloadLength),
    })
    offset += size
  }
  return pages
}

function makeOggPage(serial: number, sequence: number, headerType: number, granule: bigint, segments: number[], payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(27 + segments.length + payload.length)
  header.set(ascii('OggS'), 0)
  header[4] = 0
  header[5] = headerType
  new DataView(header.buffer).setBigUint64(6, granule, true)
  new DataView(header.buffer).setUint32(14, serial, true)
  new DataView(header.buffer).setUint32(18, sequence, true)
  // checksum stays zero while it is calculated
  new DataView(header.buffer).setUint32(22, 0, true)
  header[26] = segments.length
  header.set(segments, 27)
  header.set(payload, 27 + segments.length)
  new DataView(header.buffer).setUint32(22, oggCrc(header), true)
  return header
}

function packetSegments(packet: Uint8Array): number[] {
  const segments: number[] = []
  let left = packet.length
  while (left >= 255) { segments.push(255); left -= 255 }
  segments.push(left)
  return segments
}

function packetPages(packet: Uint8Array, serial: number, startSequence: number, bos: boolean): { pages: Uint8Array[]; next: number } {
  const pages: Uint8Array[] = []
  let sequence = startSequence
  let offset = 0
  let first = true
  while (offset < packet.length || (packet.length === 0 && first)) {
    const segments: number[] = []
    let payloadLength = 0
    while (segments.length < 255 && offset < packet.length) {
      const size = Math.min(255, packet.length - offset)
      segments.push(size)
      payloadLength += size
      offset += size
    }
    if (offset >= packet.length && (segments.length === 0 || segments[segments.length - 1] === 255)) segments.push(0)
    const continuation = !first
    const headerType = (bos && first ? 0x02 : 0) | (continuation ? 0x01 : 0)
    pages.push(makeOggPage(serial, sequence, headerType, 0n, segments, packet.subarray(offset - payloadLength, offset)))
    sequence += 1
    first = false
  }
  return { pages, next: sequence }
}

/**
 * Replaces the Vorbis comment packet while keeping the original audio pages untouched. The
 * encoder puts the comment and setup headers on one page, so both header packets are rebuilt
 * and the following pages only get their sequence numbers and checksums refreshed.
 */
export function withOggTags(ogg: Uint8Array, comment: Uint8Array): Uint8Array {
  const pages = parseOggPages(ogg)
  if (pages.length < 3) return ogg
  const packets: Uint8Array[] = []
  const endPages: number[] = []
  let chunks: Uint8Array[] = []
  pages.forEach((page, pageIndex) => {
    let at = 0
    for (const size of page.segments) {
      chunks.push(page.payload.subarray(at, at + size))
      at += size
      if (size < 255) {
        packets.push(concat(chunks))
        chunks = []
        endPages.push(pageIndex)
      }
    }
  })
  if (packets.length < 3 || !(packets[0][0] === 1 && packets[1][0] === 3)) return ogg
  const serial = pages[0].serial
  const headerEnd = endPages[2]
  const audioPages = pages.slice(headerEnd + 1)
  let sequence = 0
  const headerPages: Uint8Array[] = []
  for (const [index, packet] of [packets[0], comment, packets[2]].entries()) {
    const built = packetPages(packet, serial, sequence, index === 0)
    headerPages.push(...built.pages)
    sequence = built.next
  }
  const shift = headerPages.length - (headerEnd + 1)
  const audio = audioPages.map((page) => {
    const copy = ogg.slice(page.offset, page.offset + page.size)
    const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    view.setUint32(18, page.sequence + shift, true)
    view.setUint32(22, 0, true)
    view.setUint32(22, oggCrc(copy), true)
    return copy
  })
  return concat([...headerPages, ...audio])
}

function infoChunk(id: string, value: string): Uint8Array {
  const text = encoder.encode(value)
  const padded = text.length % 2 === 0 ? text : concat([text, new Uint8Array([0])])
  return concat([ascii(id), u32le(text.length), padded])
}

/** 16-bit PCM WAV with both a LIST/INFO block and a full ID3 chunk (cover included). */
export function encodeWav(buffer: AudioBuffer, track: Track, art?: Artwork): Uint8Array {
  const channels = Math.min(2, buffer.numberOfChannels)
  const frames = buffer.length
  const dataBytes = frames * channels * 2
  const fmt = new Uint8Array(16)
  const fmtView = new DataView(fmt.buffer)
  fmtView.setUint16(0, 1, true)
  fmtView.setUint16(2, channels, true)
  fmtView.setUint32(4, buffer.sampleRate, true)
  fmtView.setUint32(8, buffer.sampleRate * channels * 2, true)
  fmtView.setUint16(12, channels * 2, true)
  fmtView.setUint16(14, 16, true)
  const infoItems = [
    infoChunk('INAM', track.title),
    infoChunk('IART', track.artist),
    infoChunk('IPRD', track.album),
    infoChunk('IGNR', track.genre),
    infoChunk('ICRD', String(track.year || '')),
    infoChunk('ICMT', 'Downloaded with Leafy'),
  ]
  const info = concat([ascii('LIST'), u32le(4 + infoItems.reduce((sum, item) => sum + item.length, 0)), ascii('INFO'), ...infoItems])
  const id3 = buildId3Tag(track, art)
  const id3Chunk = concat([ascii('id3 '), u32le(id3.length), id3, id3.length % 2 ? new Uint8Array([0]) : new Uint8Array(0)])
  const dataHeader = concat([ascii('data'), u32le(dataBytes)])
  const riffSize = 4 + 8 + fmt.length + info.length + id3Chunk.length + dataHeader.length + dataBytes
  const header = concat([ascii('RIFF'), u32le(riffSize), ascii('WAVE'), ascii('fmt '), u32le(fmt.length), fmt, info, id3Chunk, dataHeader])
  const output = new Uint8Array(header.length + dataBytes)
  output.set(header, 0)
  const view = new DataView(output.buffer)
  let at = header.length
  const left = buffer.getChannelData(0)
  const right = channels > 1 ? buffer.getChannelData(1) : undefined
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = channel === 0 ? left[frame] : right![frame]
      const value = Math.max(-1, Math.min(1, sample))
      view.setInt16(at, value < 0 ? value * 0x8000 : value * 0x7fff, true)
      at += 2
    }
  }
  return output
}

export function extensionForMime(mime: string): string {
  const value = mime.toLowerCase().split(';')[0]
  if (value.includes('mpeg') || value.includes('mp3')) return 'mp3'
  if (value.includes('ogg') || value.includes('vorbis')) return 'ogg'
  if (value.includes('wav') || value.includes('wave')) return 'wav'
  if (value.includes('mp4') || value.includes('m4a') || value.includes('aac')) return 'm4a'
  if (value.includes('flac')) return 'flac'
  return 'audio'
}

export function downloadFileName(track: Track, extension: string): string {
  const base = (track.artist + ' - ' + track.title)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  return (base || 'Leafy track') + '.' + extension
}
