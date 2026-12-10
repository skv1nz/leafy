import type { Track } from './types'
import { mediaProxyUrl, prefetchMedia } from '../lib/media'
import { latinKey, normalizeTitle } from './artistCatalog'
import { findSoundcloudFullTrack, getSoundcloudClientId, isArtistPage, resolveSoundcloudStream, soundcloudUploader, type SoundcloudStream } from '../sources/soundcloud'
import { searchSources } from '../sources'
import { youtubeSource } from '../sources/youtube'
import { getCachedUrl } from '../audio/offline'

export type StreamCredentials = { spotify: string; soundcloud: string; yandex: string }

// Platforms that only ever hand out a short preview. SoundCloud comes first in every chain:
// it is the only source besides YouTube that has the whole song.
const PREVIEW_SOURCES = ['itunes', 'spotify', 'yandex']

// SoundCloud is full of teasers: a 30-second cut of a song that the uploader titled with the song
// name plus "сниппет". Playing one looks like a broken track (it stops after half a minute), and
// a title search happily returns it for the real song. Rows like this are not the recording.
export const SNIPPET = /(?<![\p{L}\p{N}])(?:снипп?ет|снипет|snippet|teaser|тизер|отрывок|фрагмент)(?![\p{L}\p{N}])/iu
const SNIPPET_WORD_G = /(?<![\p{L}\p{N}])(?:снипп?ет|снипет|snippet|teaser|тизер|отрывок|фрагмент)(?![\p{L}\p{N}])/giu
const SNIPPET_TAG_G = /[[(]\s*(?:snippet|teaser|снипп?ет|снипет)[^)\]]{0,24}[)\]]/giu

export type StreamPolicy = {
  /** A whole song found on YouTube Music, played in the app's hidden window. */
  youtube: boolean
  /** Thirty-second previews: the track's own, its fallback URL, or one from another platform. */
  previews: boolean
}
export const DEFAULT_STREAM_POLICY: StreamPolicy = { youtube: true, previews: true }
export type StreamOptions = { policy?: StreamPolicy }

const previewCache = new Map<string, Track | undefined>()
const youtubeCache = new Map<string, Track | undefined>()

function withStream(track: Track, stream: SoundcloudStream): Track {
  return { ...track, previewUrl: mediaProxyUrl(stream.url), hls: stream.hls }
}

async function soundcloudStream(id: string | number, clientId: string | undefined, allowRefresh = true): Promise<SoundcloudStream | undefined> {
 if (!id) return undefined
 // A refresh skips the cached signature: the CDN refuses one that has run out, and the caller
 // only gets here because the previous attempt made no sound.
 const first = clientId ? await resolveSoundcloudStream(String(id), clientId, { refresh: true }).catch(() => undefined) : undefined
 if (first || !allowRefresh) return first
 // A stale public id answers with 401, which used to send a SoundCloud row straight to a
 // thirty-second preview. Ask the shell for a fresh id and retry the same upload once.
 const fresh = await getSoundcloudClientId(true)
 if (!fresh || fresh === clientId) return first
 return resolveSoundcloudStream(String(id), fresh, { refresh: true }).catch(() => undefined)
}

/**
 * Streams to try for one track, best first: its own SoundCloud upload, another SoundCloud upload
 * of the same recording, a full-length YouTube Music video, then previews (own and other
 * platforms). The generator talks to the network only when the previous option failed, so a
 * healthy track still costs the same two SoundCloud calls it did before.
 * The policy decides whether the two last resorts are allowed at all.
 */
export async function* playableVariants(
  track: Track,
  credentials: StreamCredentials,
  { policy = DEFAULT_STREAM_POLICY }: StreamOptions = {},
  ): AsyncGenerator<Track> {
 // Cached original bytes win over every network request: instant start and offline playback.
 const cached = await getCachedUrl(track.id).catch(() => undefined)
 if (cached) {
 const cachedCandidate: Track & { cacheHit: true } = { ...track, previewUrl: cached, hls: false, cacheHit: true }
 yield cachedCandidate
 // If that yield resumes, the cached bytes could not be played (a revoked blob URL or a
 // damaged record from an older app version). Keep resolving the same track from the network
 // instead of declaring it unplayable: the cache is an optimization, not a dead end.
 }
 // Leafy Lab tracks are rendered by the synthesiser: there is no remote stream to find.
 if (track.source === 'leefy') {
 yield track
 return
 }
 const isYoutubeRow = track.source === 'youtube'
 const seen = new Set<string>()

 // A row that already names its exact YouTube video opens it first: the hidden player is the
 // fast path, and the platform search added several seconds before a single note was heard.
 // If this yield resumes, the video did not start and the code below keeps looking.
 if (isYoutubeRow && policy.youtube) yield track

 // Resolved lazily, after the direct YouTube attempt. A healthy video costs no SoundCloud
 // requests; a blocked one gets a real fallback instead of the dead "no source" row.
 const clientId = credentials.soundcloud.trim() || await getSoundcloudClientId()
 const allowRefresh = !credentials.soundcloud.trim()
 // A library row that came from a teaser is the teaser, not the song: playing it stops after
 // thirty seconds and reads as a broken track. The full recording is looked up by the title
 // without the teaser label, and the cut itself is only offered once nothing better exists.
 const teaser = isSnippetTrack(track)
 let ownId = track.source === 'soundcloud' && !teaser ? track.id.replace(/^sc-/, '') : undefined
 // A stored row may point at a page that only re-uploaded the song: that page plays the wrong file
 // and its profile opens as a fake artist. Ask who posted the upload before trusting it, and let
 // the official look-up below take over when the page is not the artist's own.
 if (ownId && clientId) {
 const upload = await soundcloudUploader(ownId, clientId).catch(() => undefined)
 if (upload && !upload.verified && !isArtistPage(upload.page, track.artist)) ownId = undefined
 }

 let triedOwn = false
 if (ownId) {
 const stream = await soundcloudStream(ownId, clientId, allowRefresh)
 if (stream) {
 seen.add(stream.url)
 prefetchMedia(stream.url)
 // Reaching the next line means this stream did not play, so a search for the official
 // upload is now worth its round-trip.
 yield withStream(track, stream)
 triedOwn = true
 }
 }

 // A YouTube row that already failed also lands here. Matching its recording on SoundCloud
 // is what turns "no available source" into a playable song for blocked or removed videos.
 const lookupTitle = teaser ? stripSnippetTag(track.title) || track.title : track.title
 // A teaser's own runtime is half a minute, so the length check has to be dropped when the
 // search is for the song it advertises; otherwise only another cut could ever match.
 const lookupLength = teaser ? 0 : track.duration
 const fallbackId = track.cloudId ?? (!triedOwn && clientId ? await findSoundcloudFullTrack(lookupTitle, track.artist, clientId, lookupLength, allowRefresh) : undefined)
 if (fallbackId && String(fallbackId) !== ownId) {
 const stream = await soundcloudStream(fallbackId, clientId, allowRefresh)
 if (stream && !seen.has(stream.url)) {
 seen.add(stream.url)
 prefetchMedia(stream.url)
 yield withStream(track, stream)
 }
 }

 // A YouTube row already names its exact video; every other row still gets a full-length
 // look-up, because that link is the only honest alternative to a preview. A teaser is searched
 // by the song's own name, so the label in the title cannot spoil the match.
 if (!isYoutubeRow) {
 const video = await findYouTubeMatch(teaser ? { ...track, title: lookupTitle, duration: 0 } : track)
 if (video && policy.youtube) yield video
 }
 // No full recording of the advertised song exists: the cut is still what the row holds, so it
 // is offered instead of an unrelated thirty-second preview of somebody else's upload.
 if (teaser) {
 const own = await soundcloudStream(track.id.replace(/^sc-/, ''), clientId, allowRefresh)
 if (own && !seen.has(own.url)) {
 seen.add(own.url)
 yield withStream(track, own)
 }
 }
 if (!policy.previews) return

  const ownPreview = track.previewUrl && !track.hls ? track.previewUrl : undefined
  if (ownPreview && !seen.has(ownPreview)) {
    seen.add(ownPreview)
    yield { ...track, previewUrl: ownPreview, hls: false }
  }

  if (track.fallbackUrl && !seen.has(track.fallbackUrl)) {
    seen.add(track.fallbackUrl)
    yield { ...track, previewUrl: track.fallbackUrl, hls: false }
  }

  const other = await previewFromOtherPlatforms(track, credentials)
  if (other?.previewUrl && !seen.has(other.previewUrl)) {
    seen.add(other.previewUrl)
    yield other
  }
}

function sameTitle(a: string, b: string): boolean {
  return normalizeTitle(a) === normalizeTitle(b) || latinKey(a) === latinKey(b)
}

function artistFits(track: Track, candidate: Track): boolean {
  const want = normalizeTitle(track.artist)
  const got = normalizeTitle(candidate.artist)
  if (!want || !got) return true
  return got === want || got.includes(want) || want.includes(got)
}

/** A 30 s preview from another platform beats silence, but only for the same recording. */
function pickPreview(track: Track, found: Track[]): Track | undefined {
  const close = found.filter((item) => item.previewUrl && sameTitle(item.title, track.title))
  return close.find((item) => artistFits(track, item) && item.source === track.source)
    ?? close.find((item) => artistFits(track, item))
    ?? close[0]
}

/**
 * The last full-length option: YouTube Music usually has the whole song even when the platform the
 * track came from does not. Only a real title match is accepted - a random search hit would play
 * somebody else's video.
 */
export async function findYouTubeMatch(track: Track): Promise<Track | undefined> {
  const cached = youtubeCache.get(track.id)
  if (cached) return cached
  try {
    const found = await youtubeSource.search(`${track.artist} ${track.title}`.trim(), { spotify: '', soundcloud: '', yandex: '' })
    const wanted = normalizeTitle(track.title)
    const wantedKey = latinKey(track.title)
    const artist = normalizeTitle(track.artist)
    const scored = found
      .filter((item) => item.source === 'youtube' && item.duration > 30 && item.duration < 3600)
      .map((item) => {
        const title = normalizeTitle(item.title)
        const exact = title === wanted || latinKey(item.title) === wantedKey
        const contains = wanted.length > 3 && (title.includes(wanted) || wanted.includes(title))
        const artistHit = artist.length > 1 && (title.includes(artist) || normalizeTitle(item.artist).includes(artist))
        const drift = track.duration > 0 ? Math.abs(item.duration - track.duration) : 0
        return { item, score: (exact ? 100 : contains ? 55 : 0) + (artistHit ? 25 : 0) - Math.min(30, drift / 6) }
      })
      .filter((entry) => entry.score >= 55)
      .sort((a, b) => b.score - a.score)
    const pick = scored[0]?.item
    // Only hits are remembered: a failed search must be retried on the next click.
    if (pick) youtubeCache.set(track.id, pick)
    return pick
  } catch {
    return undefined
  }
}

async function previewFromOtherPlatforms(track: Track, credentials: StreamCredentials): Promise<Track | undefined> {
  const cached = previewCache.get(track.id)
  if (cached) return cached
  try {
    const result = await searchSources(`${track.artist} ${track.title}`.trim(), credentials, PREVIEW_SOURCES)
    const pick = pickPreview(track, result.tracks)
    const value = pick?.previewUrl ? { ...track, previewUrl: pick.previewUrl, hls: false } : undefined
    // Only hits are remembered: a failed search must be retried on the next click.
    if (value) previewCache.set(track.id, value)
    return value
  } catch {
    return undefined
  }
}
/** Whether a row is a teaser of a song rather than the song: the player must not queue it. */
export function isSnippetTrack(track: Track): boolean {
  return track.source === 'soundcloud' && SNIPPET.test(track.title)
}

/** "Song (сниппет)" -> "Song": the teaser label is not part of the song's name. */
function stripSnippetTag(title: string): string {
  return title
    .replace(SNIPPET_TAG_G, ' ')
    .replace(SNIPPET_WORD_G, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s\-–—]+$/, '')
    .trim()
}

/** The first progressive (not HLS/YouTube) stream, for caching or saving a real file. */
/** Best downloadable variant: a direct file wins, HLS is accepted and fetched segment by segment. */
export async function resolveDownloadStream(track: Track, credentials: StreamCredentials): Promise<Track | undefined> {
  for await (const candidate of playableVariants(track, credentials, { policy: { youtube: false, previews: true } })) {
    if (candidate.previewUrl && candidate.source !== 'youtube') return candidate
  }
  return undefined
}
