import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import { engine } from '../audio/engine'
import { scheduleAutoCache } from '../audio/download'
import { primeOfflineCache, removeCachedRecord } from '../audio/offline'
import { EQ_BANDS } from '../audio/eq'
import { CATALOG, trackById as catalogTrack } from '../data/catalog'
import { knownTracks as mergeTracks } from '../data/artists'
import { loadArtistCatalog as fetchArtistCatalog, type ArtistCatalog } from '../data/artistCatalog'
import type { Playlist, SourceId, Track } from '../data/types'
import { artworkFor, sampleRemotePalette } from '../lib/artwork'
import { prefetchMedia } from '../lib/media'
import { clearSearchSnapshot, readSearchSnapshot } from '../lib/searchSession'
import { findSoundcloudFullTrack, getSoundcloudClientId, resolveSoundcloudStream } from '../sources/soundcloud'
import { playableVariants, type StreamPolicy } from '../data/streams'
import { resetYtClock, setYtClock, ytClock, ytPosition } from '../lib/ytClock'
import type { Palette } from '../lib/color'
import { DEFAULT_THEME, normalizeTheme, type Theme } from '../lib/theme'
import { translate, type Locale, type TranslationKey } from '../i18n'
import type { ListenEvent } from '../lib/recap'
import { announceSeek } from '../lib/seek'
import { primaryArtist } from '../lib/credits'

type YouTubeState = {
  videoId?: string
 time?: number
  duration?: number | null
  paused?: boolean
  ended?: boolean
  volume?: number
  rate?: number
 muted?: boolean
  blocked?: boolean
  /** The page painted its "video unavailable" card: this request will never make a sound. */
  failed?: boolean
}

/**
 * Opening the window is not the same as hearing it: YouTube can answer with a sign-in wall or
 * simply never start. The fallback only counts once the video is really running, otherwise the
 * next source in the chain still gets its turn.
 */
async function waitYouTubeStart(timeoutMs = 10000): Promise<boolean> {
  const bridge = window.leafy?.yt
  if (!bridge) return false
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => window.setTimeout(resolve, 150))
    const answer = await bridge('state') as { ok?: boolean; value?: YouTubeState } | undefined
    const state = answer?.value
    if (!answer?.ok || !state) continue
    if (state.blocked) return false
    if (Number(state.time) > 0.15 && !state.paused) return true
    if (state.ended) return false
  }
  return false
}

export type View =
  | 'discover'
  | 'search'
  | 'library'
  | 'playlists'
  | 'playlist'
  | 'artists'
  | 'artist'
  | 'releases'
  | 'stats'
  | 'recap'
  | 'equalizer'
  | 'settings'
  | 'account'
  | 'transfer'
type NavEntry = { view: View; playlistId: string | null; artistName: string | null }
export type RepeatMode = 'off' | 'all' | 'one'
export type QueueSort = 'title' | 'artist' | 'duration'
export type SourceStatus = 'idle' | 'checking' | 'ok' | 'fail'
export type SourceStatusMap = Record<'spotify' | 'soundcloud' | 'yandex' | 'itunes' | 'youtube', SourceStatus>

export type Credentials = { spotify: string; soundcloud: string; yandex: string }

const STORAGE_KEY = 'leafy.v1'
// Playback spot lives outside the React state: it is written every few seconds while music plays
// and must never re-render anything.
const RESUME_KEY = 'leafy.resume.v1'

/** Resolve the next stream while the current one plays, so a skip does not wait for the API. */
function warmStream(track: Track, credentials: Credentials) {
  if (track.source === 'leefy') return
  void (async () => {
    const clientId = credentials.soundcloud.trim() || await getSoundcloudClientId()
    if (!clientId) return
    if (track.source === 'soundcloud') {
 const stream = await resolveSoundcloudStream(track.id.replace(/^sc-/, ''), clientId)
 if (stream) prefetchMedia(stream.url)
      return
    }
    // YouTube and preview-only rows can still play from a full SoundCloud upload. Do that
    // lookup now: the result and its stream stay cached for the upcoming click.
    const id = track.cloudId ?? await findSoundcloudFullTrack(track.title, track.artist, clientId, track.duration, !credentials.soundcloud.trim())
    if (id) {
 const stream = await resolveSoundcloudStream(String(id), clientId)
 if (stream) prefetchMedia(stream.url)
 }
  })().catch(() => undefined)
}

function buildOrder(list: Track[], current: Track, shuffle: boolean, smart = false): Track[] {
 if (!shuffle && !smart) return list
 const rest = list.filter((item) => item.id !== current.id)
 if (!smart) {
 for (let i = rest.length - 1; i > 0; i -= 1) {
 const j = Math.floor(Math.random() * (i + 1))
 ;[rest[i], rest[j]] = [rest[j], rest[i]]
 }
 return [current, ...rest]
 }
 // Smart shuffle keeps the current song and then picks by ear instead of by dice: it avoids the
 // same artist twice in a row, spaces genres out and gives the original order a small nudge so a
 // curated playlist still feels curated. The jitter keeps it different every time it is turned on.
 const pool = [...rest]
 const order: Track[] = [current]
 const recentArtists = [current.artist.trim().toLowerCase()]
 let lastGenre = current.genre
 while (pool.length > 0) {
 let best = 0
 let bestScore = -Infinity
 for (let i = 0; i < pool.length; i += 1) {
 const track = pool[i]
 const artist = track.artist.trim().toLowerCase()
 let score = Math.random() * 5
 if (artist === recentArtists[recentArtists.length - 1]) score -= 42
 else if (recentArtists.slice(-2).includes(artist)) score -= 16
 if (track.genre === lastGenre) score -= 7
 else score += 3
 // Tracks near the top of the list the listener chose keep a slight advantage.
 score += (1 - i / pool.length) * 2.5
 if (score > bestScore) { bestScore = score; best = i }
 }
 const [next] = pool.splice(best, 1)
 order.push(next)
 recentArtists.push(next.artist.trim().toLowerCase())
 if (recentArtists.length > 3) recentArtists.shift()
 lastGenre = next.genre
 }
 return order
}

function rememberPlay(state: Persisted, track: Track): Persisted {
 const base = withTrack(state, track)
 return {
 ...base,
 plays: { ...base.plays, [track.id]: (base.plays[track.id] ?? 0) + 1 },
 history: [track.id, ...base.history.filter((id) => id !== track.id)].slice(0, HISTORY_LIMIT),
 }
}

/** Add a listen or refresh one that is still playing; ids make the refresh idempotent. */
function rememberListen(state: Persisted, event: ListenEvent): Persisted {
 const exists = state.listenEvents.some((item) => item.id === event.id)
 const next = exists
 ? state.listenEvents.map((item) => (item.id === event.id ? event : item))
 : [...state.listenEvents, event]
 return {
 ...state,
 listenEvents: next.length > LISTEN_EVENT_LIMIT ? next.slice(next.length - LISTEN_EVENT_LIMIT) : next,
 }
}

type ResumePoint = { id: string; position: number; duration: number }

/** 'track' stops at the end of the song that is playing, 'album' at the end of the current list. */
export type SleepMode = 'timer' | 'track' | 'album'
export type SleepState = { minutes: number | null; until: number | null; mode: SleepMode | null }
/** Playback settings that live in the Settings view. */
export type StreamSettings = { crossfade: number; streamPolicy: StreamPolicy }
/** How large cover art is drawn in lists and playlist cards. */
export type ArtScale = 'compact' | 'cozy' | 'large'

type Persisted = {
  locale: Locale
  liked: string[]
  plays: Record<string, number>
  /** Seconds actually spent playing, measured by the store — skipped tracks do not add minutes. */
  listenSeconds: number
  /** Local, timestamped listens that power the year recap. Never leaves this device. */
  listenEvents: ListenEvent[]
 /** Recently played ids, newest first. Snapshots live in `tracks`, so history survives a restart. */
 history: string[]
  /** Tracks rejected from the wave with «Не моё». Kept locally, like every other signal. */
  waveHidden: string[]
  /** Artist names hidden from the wave; lower-cased so spelling differences do not leak them back. */
  waveHiddenArtists: string[]
  /** Snapshots of tracks that came from a source: the catalogue cannot restore them by id. */
  tracks: Record<string, Track>
  playlists: Playlist[]
  /** Artist names as they were written on the track; the key is the lower-cased name. */
  artists: string[]
 /** Platforms that may feed the queue; search never mixes ones it was not given. */
 searchSources: SourceId[]
  volume: number
 /** 1 is normal speed; streams and generated buffers both honour it. */
 playbackRate: number
 eq: number[]
  preamp: number
  shuffle: boolean
  /** Spotify-style smart shuffle: artist spacing and genre variety, not a plain random walk. */
  smartShuffle: boolean
  repeat: RepeatMode
  credentials: Credentials
/** Seconds of overlap between two tracks; 0 turns the crossfade off. */
crossfade: number
/** What may stand in when a track's own stream is gone. SoundCloud is always tried first. */
streamPolicy: StreamPolicy
 /** The left rail folds to icons so a small laptop can give the page its width back. */
 railCollapsed: boolean
 /** Discord Rich Presence with the current track; off means nothing leaves the machine. */
 discordRpc: boolean
 /** Keep recently played full tracks on disk for instant replay and offline listening. */
 cachePlayed: boolean
 /** Automatic cache budget in megabytes; explicit downloads are never pruned. */
 cacheLimitMb: number
 /** Look and feel chosen by the listener; empty colours keep the cover palette. */
 theme: Theme
  /** Cover size in lists and grids; a personal comfort setting, saved with the rest of the look. */
  artScale: ArtScale
}

const DEFAULTS: Persisted = {
  locale: 'ru',
  liked: [],
  plays: {},
  listenSeconds: 0,
  listenEvents: [],
 history: [],
  waveHidden: [],
  waveHiddenArtists: [],
  tracks: {},
  playlists: [],
  artists: [],
 searchSources: ['soundcloud'],
  volume: 0.78,
 playbackRate: 1,
 eq: EQ_BANDS.map(() => 0),
  preamp: 0,
  shuffle: false,
  smartShuffle: false,
  repeat: 'all',
  credentials: { spotify: '', soundcloud: '', yandex: '' },
crossfade: 2,
streamPolicy: { youtube: true, previews: true },
 railCollapsed: false,
 discordRpc: true,
 cachePlayed: true,
 cacheLimitMb: 1024,
 theme: DEFAULT_THEME,
 artScale: 'cozy',
}

// A track kept by id alone only survives if the catalogue can find it; everything that came from
// iTunes, SoundCloud or YouTube would vanish on the next launch, and with it the whole "My tracks" list.
const TRACK_MEMORY_LIMIT = 240
const HISTORY_LIMIT = 60
/** About a year of heavy listening; keeps localStorage comfortably small. */
const LISTEN_EVENT_LIMIT = 8000

// The old shipped catalogue was demo content, and its rows live on in saves as snapshots with
// an `lf-` id. They are not songs: they have no stream and no owner, so they are dropped here
// together with their plays and playlist slots.
const LEGACY_DEMO_ID = /^lf-\d+$/
const LEGACY_DEMO_ARTISTS = new Set([
 'sontse', 'mirra', 'nils vetra', 'kite season', 'ada lume', 'kruzha', 'halo fields', 'murom', 'otto rill',
])
const isLegacyDemo = (track: Track | undefined): boolean => Boolean(track && track.source === 'leefy' && LEGACY_DEMO_ID.test(track.id))

function withTrack(state: Persisted, track: Track): Persisted {
  const tracks = { ...state.tracks, [track.id]: track }
  const ids = Object.keys(tracks)
  if (ids.length > TRACK_MEMORY_LIMIT) {
    // Liked, played, collected and followed tracks are the ones worth keeping; the rest is just a
    // scrolling history.
    const followed = new Set(state.artists.map((name) => name.trim().toLowerCase()))
    const keep = new Set([
      // The track being written must survive its own insertion; otherwise a full memory trims
      // the new snapshot before the caller can reference it from likes or a playlist.
      track.id,
      ...state.liked,
      ...Object.keys(state.plays),
      ...state.history,
      ...state.playlists.flatMap((playlist) => playlist.trackIds),
      ...Object.values(tracks)
        .filter((track) => followed.has(track.artist.trim().toLowerCase()))
        .map((track) => track.id),
    ])
    for (const id of ids) {
      if (Object.keys(tracks).length <= TRACK_MEMORY_LIMIT) break
      if (!keep.has(id)) delete tracks[id]
    }
  }
  return { ...state, tracks }
}

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as Partial<Persisted>
    const liked = Array.isArray(parsed.liked) ? parsed.liked : DEFAULTS.liked
    const plays = parsed.plays ?? DEFAULTS.plays
 const history = Array.isArray(parsed.history) ? parsed.history.filter((id): id is string => typeof id === 'string') : []
  const waveHidden = Array.isArray(parsed.waveHidden) ? parsed.waveHidden.filter((id): id is string => typeof id === 'string') : []
  const waveHiddenArtists = Array.isArray(parsed.waveHiddenArtists) ? parsed.waveHiddenArtists.filter((name): name is string => typeof name === 'string') : []
    const tracks: Record<string, Track> = { ...(parsed.tracks ?? {}) }
    for (const [id, track] of Object.entries(tracks)) { if (isLegacyDemo(track)) delete tracks[id] }
 // Old saves kept only ids; fill in whatever the catalogue still knows about them.
    for (const id of [...liked, ...Object.keys(plays), ...history]) {
      if (!tracks[id]) {
        const known = catalogTrack(id)
        if (known) tracks[id] = known
      }
    }
    // A like saved by an older build has no snapshot and no catalogue entry, so nothing can ever
    // draw it again. Keeping the id would only inflate the counter on the rail.
    const shownLiked = liked.filter((id) => Boolean(tracks[id]))
 const shownPlays = Object.fromEntries(Object.entries(plays).filter(([id, count]) => Number(count) > 0 && Boolean(tracks[id]) && !isLegacyDemo(tracks[id])))
    // Older builds counted a play the moment a track started and then added its full duration, so
    // skipping ten songs looked like an hour of listening. Rebuild those saves at a conservative
    // 30 seconds per play; from now on the store measures real playback seconds instead.
    const storedSeconds = Number(parsed.listenSeconds)
    const listenSeconds = Number.isFinite(storedSeconds) && storedSeconds >= 0
      ? Math.round(storedSeconds)
      : Object.values(shownPlays).reduce((sum, count) => sum + Number(count) * 30, 0)
    // Timed listens start with this build. Older saves only had a plays counter, so seed one
    // aggregate row per track to keep its totals, then exclude those rows from clock charts.
    let listenEvents: ListenEvent[] = (Array.isArray(parsed.listenEvents) ? parsed.listenEvents : [])
      .filter((event): event is ListenEvent => Boolean(
        event && typeof event.id === 'string' && typeof event.trackId === 'string'
        && Number.isFinite(event.at) && Number.isFinite(event.seconds),
      ))
      .map((event) => ({
        id: event.id,
        trackId: event.trackId,
        at: Number(event.at),
        seconds: Math.max(0, Math.round(Number(event.seconds))),
        count: Math.max(1, Math.round(Number(event.count) || 1)),
        legacy: Boolean(event.legacy),
      }))
    if (listenEvents.length === 0 && Object.keys(shownPlays).length > 0) {
      const totalCount = Object.values(shownPlays).reduce((sum, count) => sum + Math.max(1, Number(count) || 1), 0)
      const seededSeconds = listenSeconds > 0 ? listenSeconds : totalCount * 30
      const seedAt = new Date(new Date().getFullYear(), 0, 1, 12).getTime()
      listenEvents = Object.entries(shownPlays).map(([id, count]) => {
        const numeric = Math.max(1, Number(count) || 1)
        return {
          id: `legacy:${id}`,
          trackId: id,
          at: seedAt,
          seconds: Math.round((seededSeconds * numeric) / totalCount),
          count: numeric,
          legacy: true,
        }
      })
    }
    listenEvents = listenEvents
      .sort((a, b) => a.at - b.at)
      .slice(-LISTEN_EVENT_LIMIT)
    const playlists = (Array.isArray(parsed.playlists) ? parsed.playlists : [])
      .filter((item): item is Playlist => Boolean(item && typeof item.id === 'string' && typeof item.name === 'string'))
      .map((item) => ({
        ...item,
        trackIds: Array.isArray(item.trackIds) ? item.trackIds.filter((id) => Boolean(tracks[id])) : [],
        repeat: Boolean(item.repeat),
      }))
    const artists = Array.isArray(parsed.artists)
 ? parsed.artists.filter((item): item is string => typeof item === 'string' && !LEGACY_DEMO_ARTISTS.has(item.trim().toLowerCase()))
 : []
    return {
      ...DEFAULTS,
      ...parsed,
      liked: shownLiked,
      plays: shownPlays,
      listenSeconds,
      listenEvents,
 history: history.filter((id) => Boolean(tracks[id]) && !isLegacyDemo(tracks[id])).slice(0, HISTORY_LIMIT),
      waveHidden,
      waveHiddenArtists,
      tracks,
      playlists,
      artists,
      eq: Array.isArray(parsed.eq) && parsed.eq.length === EQ_BANDS.length ? parsed.eq : DEFAULTS.eq,
      credentials: { ...DEFAULTS.credentials, ...(parsed.credentials ?? {}) },
 crossfade: Number.isFinite(parsed.crossfade) ? Math.min(5, Math.max(0, Number(parsed.crossfade))) : DEFAULTS.crossfade,
 playbackRate: Number.isFinite(parsed.playbackRate) ? Math.min(2, Math.max(0.5, Number(parsed.playbackRate))) : DEFAULTS.playbackRate,
 streamPolicy: {
 youtube: parsed.streamPolicy?.youtube !== false,
 previews: parsed.streamPolicy?.previews !== false,
 },
 railCollapsed: Boolean(parsed.railCollapsed),
 smartShuffle: Boolean(parsed.smartShuffle) && Boolean(parsed.shuffle),
 // Presence is on by default: it is the point of the integration, and the pipe stays
 // closed until Discord itself is running.
 discordRpc: parsed.discordRpc !== false,
 cachePlayed: parsed.cachePlayed !== false,
 cacheLimitMb: Number.isFinite(parsed.cacheLimitMb) ? Math.min(8192, Math.max(256, Math.round(Number(parsed.cacheLimitMb)))) : DEFAULTS.cacheLimitMb,
 theme: normalizeTheme(parsed.theme),
 artScale: parsed.artScale === 'compact' || parsed.artScale === 'large' ? parsed.artScale : 'cozy',
    }
  } catch {
    return DEFAULTS
  }
}

type StoreValue = {
  locale: Locale
  setLocale: (locale: Locale) => void
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string
  view: View
  setView: (view: View) => void
 canGoBack: boolean
 canGoForward: boolean
 goBack: () => void
 goForward: () => void
  liked: string[]
  isLiked: (id: string) => boolean
  toggleLike: (id: string, track?: Track) => void
  /** Finds a track by id in whatever the app has seen, catalogue or not. */
  trackById: (id: string) => Track | undefined
  /** Everything the app can draw: the catalogue plus every track it has seen from a source. */
  knownTracks: Track[]
  playlists: Playlist[]
  createPlaylist: (name: string) => string
  renamePlaylist: (id: string, name: string) => void
 setPlaylistCover: (id: string, cover?: string) => void
  deletePlaylist: (id: string) => void
  toggleTrackInPlaylist: (playlistId: string, track: Track) => void
  addTracksToPlaylist: (playlistId: string, tracks: Track[]) => void
  playlistId: string | null
  openPlaylist: (id: string) => void
  togglePlaylistRepeat: (id: string) => void
  followedArtists: string[]
  isArtistFollowed: (name: string) => boolean
  toggleArtist: (name: string) => void
 /** Platforms the queue is allowed to come from; search never mixes ones it was not given. */
 searchSources: SourceId[]
 setSearchSources: (ids: SourceId[]) => void
  artistName: string | null
  openArtist: (name: string) => void
  /** Return from a profile to the page that opened it. */
  backFromArtist: () => void
  /** Full discography pulled from the platforms, or null while it is loading. */
  artistCatalog: ArtistCatalog | null
  artistLoading: boolean
  artistFailed: string[]
  loadArtistCatalog: (name: string) => void
 /** Unique tracks in listening order, newest first. */
 history: Track[]
 clearHistory: () => void
  /** Tracks and artists rejected from the wave; the filter reads them on every build. */
  waveHidden: string[]
  waveHiddenArtists: string[]
  dislikeTrack: (track: Track) => void
  hideArtistFromWave: (track: Track) => void
  restoreWaveHidden: () => void
  plays: Record<string, number>
  current: Track | null
  currentId: string | null
  playing: boolean
  loading: boolean
  /** Set when a track could not be streamed at all; the player bar shows a short note. */
  playError: string | null
  listenSeconds: number
  /** Qualified listens with timestamps; the year recap reads this. */
  listenEvents: ListenEvent[]
  duration: number
  palette: Palette | null
  volume: number
 playbackRate: number
 eq: number[]
  preamp: number
  shuffle: boolean
  smartShuffle: boolean
  repeat: RepeatMode
  queue: Track[]
 /** The order next/previous actually walk, already shuffled when shuffle is on. */
 playOrder: Track[]
  query: string
  setQuery: (value: string) => void
  credentials: Credentials
  sourceStatus: SourceStatusMap
  setCredentials: (next: Partial<Credentials>) => void
  setSourceStatus: (id: keyof SourceStatusMap, status: SourceStatus) => void
  playTrack: (track: Track, list?: Track[], shuffle?: boolean) => void
 /** Starts from a row of the queue panel, treating the rows above it as played. */
 playFromQueue: (track: Track) => void
 /** Plays the queue from its first row, in the order the panel shows. */
 playQueue: () => void
 /** Insert tracks after the current one ('next') or at the end ('last'). Duplicates are dropped. */
 enqueue: (tracks: Track[], where: 'next' | 'last') => void
 /** Move an upcoming track before `beforeId`; null puts it at the end. */
 moveInQueue: (id: string, beforeId: string | null) => void
 removeFromQueue: (id: string) => void
 /** Keep the current track and drop everything after it. */
 clearQueue: () => void
  /** Sort the upcoming run by title, artist or duration; the current track stays put. */
  sortQueue: (mode: QueueSort) => void
  togglePlay: () => void
  next: () => void
  prev: () => void
  seek: (seconds: number) => void
  setVolume: (value: number) => void
 setPlaybackRate: (value: number) => void
 setEqBand: (index: number, value: number) => void
  setEq: (values: number[]) => void
  setPreamp: (value: number) => void
  toggleShuffle: () => void
  toggleSmartShuffle: () => void
  cycleRepeat: () => void
  resetData: () => void
  youtubeVideo: string | null
  closeYouTube: () => void
  sleepAt: number | null
 sleepMinutes: number | null
 /** The sleep timer exactly as it was armed: a countdown, or the end of the track or the list. */
 sleep: SleepState
 setSleep: (minutes: number | null, mode?: SleepMode) => void
 crossfade: number
 streamPolicy: StreamPolicy
 setStreamSettings: (next: { crossfade?: number; streamPolicy?: Partial<StreamPolicy> }) => void
 railCollapsed: boolean
 toggleRail: () => void
  artScale: ArtScale
  setArtScale: (scale: ArtScale) => void
 discordRpc: boolean
 setDiscordRpc: (on: boolean) => void
 cachePlayed: boolean
 setCachePlayed: (on: boolean) => void
 cacheLimitMb: number
 setCacheLimitMb: (value: number) => void
 theme: Theme
 setTheme: (next: Partial<Theme>) => void
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  /** Warm a stream before the click: rows call this on hover and focus. */
  prewarm: (track: Track) => void
  /** Bumped by Enter in the search box: the search page runs the lookup on demand. */
  searchNonce: number
  requestSearch: () => void
}

const StoreContext = createContext<StoreValue | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [persisted, setPersisted] = useState<Persisted>(() => loadPersisted())
  const [view, setViewState] = useState<View>('discover')
 const viewRef = useRef<View>('discover')
  const [playlistId, setPlaylistId] = useState<string | null>(null)
  const [artistName, setArtistName] = useState<string | null>(null)
  // Where a profile click came from. Clicking the same artist again returns there instead of
  // reloading the profile, which makes jumping from a playlist to a guest and back one click.
   // The browser-style trail: every jump between pages lands here so Back and Forward can replay
 // the route instead of guessing where the listener came from.
 const navStackRef = useRef<NavEntry[]>([{ view: 'discover', playlistId: null, artistName: null }])
 const navIndexRef = useRef(0)
 const [navBounds, setNavBounds] = useState({ back: false, forward: false })
 const playlistIdRef = useRef<string | null>(null)
  const [artistCatalog, setArtistCatalog] = useState<ArtistCatalog | null>(null)
  const [artistLoading, setArtistLoading] = useState(false)
  const [artistFailed, setArtistFailed] = useState<string[]>([])
  const [query, setQuery] = useState(() => readSearchSnapshot()?.query ?? '')
  const [current, setCurrent] = useState<Track | null>(null)
  const [playing, setPlaying] = useState(false)
  const [loading, setLoading] = useState(false)
  const [playError, setPlayError] = useState<string | null>(null)

// The latest snapshot, available to the pagehide flush without re-subscribing every change.
const persistedRef = useRef(persisted)
persistedRef.current = persisted

  useEffect(() => {
    if (!playError) return
    const timer = window.setTimeout(() => setPlayError(null), 7000)
    return () => window.clearTimeout(timer)
  }, [playError])
  const [duration, setDuration] = useState(0)
  const [palette, setPalette] = useState<Palette | null>(null)
  const [queue, setQueue] = useState<Track[]>(CATALOG)
 const [playOrder, setPlayOrder] = useState<Track[]>(CATALOG)
  const [youtubeVideo, setYouTubeVideo] = useState<string | null>(null)
  const [sleepAt, setSleepAt] = useState<number | null>(null)
  const [sleepMinutes, setSleepMinutes] = useState<number | null>(null)
  const [sleepMode, setSleepMode] = useState<SleepMode | null>(null)
  const sleepQueueRef = useRef<'' | 'stop' | 'skip'>('')
  const [helpOpen, setHelpOpen] = useState(false)
  // Enter in the search box and the "all sources" button must end in the same lookup; a counter
  // is the cheapest way to ask the search view for it without lifting the engine into the store.
  const [searchNonce, setSearchNonce] = useState(0)
  const [sourceStatus, setSourceStatusState] = useState<SourceStatusMap>({
    spotify: 'idle',
    soundcloud: 'idle',
    yandex: 'idle',
    itunes: 'idle',
    youtube: 'idle',
  })

  const currentRef = useRef<Track | null>(null)
  const playQualifiedRef = useRef<string | null>(null)
  const listenSecondsRef = useRef(persisted.listenSeconds)
  // One open listen session per started track. It is refreshed into listenEvents every ten
  // seconds, so closing the app mid-song still keeps the minutes it actually heard.
  const listenSessionRef = useRef<{ id: string; trackId: string; at: number; seconds: number; logged: boolean } | null>(null)
  const listenSeqRef = useRef(0)
  const youtubeRef = useRef<string | null>(null)
  const durationRef = useRef(0)
  const volumeRef = useRef(persisted.volume)
 const playbackRateRef = useRef(persisted.playbackRate)
 const ytEndedRef = useRef<string | null>(null)
 const ytSeenRef = useRef<string | null>(null)
 const ytRecoverRef = useRef(0)
  const queueRef = useRef<Track[]>(CATALOG)
 const orderRef = useRef<Track[]>(CATALOG)
 const transitionRef = useRef(false)
  const credentialsRef = useRef(persisted.credentials)
  credentialsRef.current = persisted.credentials
  const shuffleRef = useRef(persisted.shuffle)
  const smartShuffleRef = useRef(persisted.smartShuffle)
  const repeatRef = useRef<RepeatMode>(persisted.repeat)

  viewRef.current = view
 currentRef.current = current
  youtubeRef.current = youtubeVideo
  durationRef.current = duration
  volumeRef.current = persisted.volume
 playbackRateRef.current = persisted.playbackRate
 shuffleRef.current = persisted.shuffle
  smartShuffleRef.current = persisted.smartShuffle
  repeatRef.current = persisted.repeat

  useEffect(() => {
 // Dragging the volume or an EQ band used to stringify the whole library and hit localStorage
 // on every input event. Coalesce a burst into one write; pagehide/visibility flush the tail.
 persistedRef.current = persisted
 const timer = window.setTimeout(() => {
 try {
 localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))
 } catch { /* storage may be full or blocked */ }
 }, 300)
 return () => window.clearTimeout(timer)
}, [persisted])

// A deferred write must not be lost if the app is closed or minimised right after a change.
useEffect(() => {
 const flush = () => {
 try {
 localStorage.setItem(STORAGE_KEY, JSON.stringify(persistedRef.current))
 } catch { /* storage may be full or blocked */ }
 }
 const onVisibility = () => {
 if (document.visibilityState === 'hidden') flush()
 }
 window.addEventListener('pagehide', flush)
 document.addEventListener('visibilitychange', onVisibility)
 return () => {
 window.removeEventListener('pagehide', flush)
 document.removeEventListener('visibilitychange', onVisibility)
 }
}, [])

  useEffect(() => {
    // Load the offline index once at startup; playback checks it before touching the network.
    void primeOfflineCache()
  }, [])

  useEffect(() => {
    engine.setVolume(persisted.volume)
    engine.setBands(persisted.eq)
    engine.setPreamp(persisted.preamp)
  }, [persisted.volume, persisted.eq, persisted.preamp])

 useEffect(() => {
 engine.setPlaybackRate(persisted.playbackRate)
 }, [persisted.playbackRate])
  useEffect(() => {
    engine.onPlayStateChange = (state) => setPlaying(state)
    return () => { engine.onPlayStateChange = null }
  }, [])

  const failedRef = useRef<string | null>(null)
  // Every click bumps this ticket. A slow lookup that finishes after the user chose another track
  // must not touch the engine, the window or the UI any more.
  const playRequestRef = useRef(0)
  const crossfadeRef = useRef(persisted.crossfade)
  const policyRef = useRef(persisted.streamPolicy)
  const sleepModeRef = useRef(sleepMode)
 // Off-screen probes read this below; declared here so every later update is visible.
 const playingRef = useRef(false)
// Engine callbacks and timers never see the next render, so they read these instead.
 crossfadeRef.current = persisted.crossfade
 policyRef.current = persisted.streamPolicy
 sleepModeRef.current = sleepMode
 playingRef.current = playing
  const flushListenSession = useCallback(() => {
    const session = listenSessionRef.current
    if (session?.logged) {
      setPersisted((prev) => rememberListen(prev, {
        id: session.id,
        trackId: session.trackId,
        at: session.at,
        seconds: session.seconds,
        count: 1,
      }))
    }
    listenSessionRef.current = null
  }, [])

  const playAt = useCallback(async (track: Track, list?: Track[], shuffle = true, transition: 'auto' | 'manual' = 'manual') => {
    flushListenSession()
    // Claim the generation before the first await: two fast clicks must not resume the first
    // request after the second one and start the older track.
    const request = ++playRequestRef.current
    // A click or a skip must never leave two songs on top of each other. Crossfade is only for
    // automatic queue transitions; manual changes cut the old voice immediately.
    const fade = transition === 'auto' ? crossfadeRef.current : 0
    // Stop the old video while the next voice is prepared, but keep the hidden window warm:
    // destroying it and loading a fresh YouTube page was the slowest part of changing tracks.
    // Never let that page hold up a new song — its pause used to wait out a 2.5 s evaluate
    // timeout whenever it was busy, which was the whole delay between a click and the first sound.
    // Fire it and resolve the stream in parallel.
    try { void window.leafy?.yt?.('pause').catch(() => undefined) } catch { /* no window */ }
    if (request !== playRequestRef.current) return
    playQualifiedRef.current = null
    listenSessionRef.current = {
      id: `${track.id}:${Date.now().toString(36)}:${++listenSeqRef.current}`,
      trackId: track.id,
      at: Date.now(),
      seconds: 0,
      logged: false,
    }
 transitionRef.current = true
    if (list) {
      const ordered = list.some((item) => item.id === track.id) ? list : [track, ...list]
      queueRef.current = ordered
      setQueue(ordered)
      const smart = smartShuffleRef.current
      const order = shuffle || smart ? buildOrder(ordered, track, true, smart) : ordered
 orderRef.current = order
 setPlayOrder(order)
    }
 else if (!orderRef.current.some((item) => item.id === track.id)) {
 const fallback = buildOrder(queueRef.current, track, shuffleRef.current, smartShuffleRef.current)
 orderRef.current = fallback
 setPlayOrder(fallback)
 }
    setCurrent(track)
    // The previous song's failure is not this song's failure. Clear it as soon as the new
    // request owns the player; a real failure below will set it again.
    setPlayError(null)
    setPalette(artworkFor(track).palette)
    if (track.artworkUrl) {
      void sampleRemotePalette(track.artworkUrl).then((sampled) => {
        if (sampled) setPalette(sampled)
      })
    }
    if (youtubeRef.current) {
      // The old video was already paused at the start of this request. Clear the player clock so
      // the bar does not keep showing the previous video while the new stream is prepared.
      youtubeRef.current = null
      setYouTubeVideo(null)
      ytEndedRef.current = null
      resetYtClock()
    }
    setLoading(true)
    // Click-to-first-sound is what "the app starts slowly" is really about, so measure it
    // instead of arguing from the wall clock.
    const playStarted = performance.now()
    try {
      let lastError: unknown = null
      let played = false
      // A cached candidate failed, but the record is dropped only after a live source proves
      // playable. If the network is down as well, the offline copy is all the listener has.
      let cacheFailure = false
      // Every variant is a different place the same song can come from: this track's SoundCloud
      // upload, another upload of the same recording, a full-length YouTube Music video, then
      // previews. The next candidate is requested only when the previous one cannot make a sound,
      // so a healthy track still costs exactly the same requests it did before.
      for await (const candidate of playableVariants(track, credentialsRef.current, { policy: policyRef.current })) {
        if (candidate.source === 'youtube' && !candidate.previewUrl) {
          // YouTube plays in its own window, so there is no audio element here to prepare; the
          // player bar follows that window's clock through ytClock instead of the engine.
          const videoId = candidate.id.replace(/^yt-/, '')
          const bridge = window.leafy?.yt
          if (!videoId || !bridge) continue
          // A previous engine track must not keep playing under the video.
          engine.stop()
          // Dropped or country-blocked videos are answered by a tiny request before the player page
          // is even touched: switching to them used to end in silence several seconds later.
          const verdict = await Promise.race([
            (bridge('probe', { videoId }) as Promise<{ ok?: boolean } | undefined>).catch(() => undefined),
            new Promise<undefined>((resolve) => { window.setTimeout(resolve, 2500) }),
          ])
          if (request !== playRequestRef.current) return
          if (verdict && verdict.ok === false) continue
          resetYtClock()
          ytClock.duration = candidate.duration || track.duration
          await bridge('open', { videoId, volume: persisted.volume })
          // Claim the window now: a click on another track during the wait below has to be able to
          // close it again.
          youtubeRef.current = videoId
          if (!(await waitYouTubeStart())) {
            if (request !== playRequestRef.current) {
              if (youtubeRef.current === videoId) {
                youtubeRef.current = null
                await bridge('close')
              }
              return
            }
            // A sign-in wall or a video that never started is not a stream: reset it and let the
            // preview candidates below have their turn. The warm window stays alive so the rest
            // of the session does not pay for a fresh YouTube page load.
            youtubeRef.current = null
            await bridge('reset')
            resetYtClock()
            continue
          }
          if (request !== playRequestRef.current) {
            if (youtubeRef.current === videoId) {
              youtubeRef.current = null
              await bridge('close')
            }
            return
          }
          youtubeRef.current = videoId
          ytEndedRef.current = null
          setYouTubeVideo(videoId)
          played = true
          setDuration(candidate.duration || track.duration)
          setPlaying(true)
          setPlayError(null)
          failedRef.current = null
          if (cacheFailure) {
            cacheFailure = false
            await removeCachedRecord(track.id).catch(() => undefined)
          }
          break
        }
        const fromCache = Boolean((candidate as Track & { cacheHit?: boolean }).cacheHit)
        try {
          if (request !== playRequestRef.current) return
          await engine.prepare(candidate)
          const length = await engine.start(candidate, 0, fade)
          const started = await engine.waitStarted(6000)
          if (request !== playRequestRef.current) return
          // 0 means another track took over while this one was still buffering.
          if (!length) return
          if (!started) {
            // A paused player is not a stalled source: the listener stopped it on purpose.
            if (!engine.isPlaying()) return
            throw new Error('stream stalled: ' + candidate.source)
          }
    performance.measure('leafy:play-start', { start: playStarted, end: performance.now() })
          played = true
          setDuration(length)
          setPlaying(true)
          setPlayError(null)
          failedRef.current = null
          if (cacheFailure) {
            cacheFailure = false
            // The live source works, so the unplayable bytes must go before the automatic cache
            // writes a fresh copy of this track.
            await removeCachedRecord(track.id).catch(() => undefined)
          }
          const cache = persistedRef.current
          if (cache.cachePlayed && candidate.source !== 'leefy' && candidate.previewUrl) {
            scheduleAutoCache(track, candidate.previewUrl, cache.cacheLimitMb * 1024 * 1024, candidate.hls)
          }
          break
        } catch (error) {
          lastError = error
          if (fromCache) cacheFailure = true
          // Only the request the user is waiting for may stop the engine: an older one stopping it
          // here would silence the track that replaced it.
          if (request === playRequestRef.current) engine.stop()
        }
      }
      if (!played) {
        // Never send the listener to a source site behind their back. An external window steals
        // focus from the player and is exactly the kind of interruption the app exists to avoid.
        throw lastError ?? new Error(`no stream for ${track.id}`)
      }
      // Warm the next song's stream while this one plays: skipping then starts almost instantly.
 const order = orderRef.current
 const index = order.findIndex((item) => item.id === track.id)
 const next = index >= 0
 ? order[index + 1] ?? (repeatRef.current === 'all' ? order[0] : undefined)
 : undefined
 if (next && next.id !== track.id) warmStream(next, credentialsRef.current)
    } catch (error) {
      if (request !== playRequestRef.current) return
      console.error('playback failed', error)
      engine.stop()
      setPlaying(false)
      failedRef.current = track.id
      setPlayError(track.id)
    } finally {
      if (request === playRequestRef.current) {
 setLoading(false)
 transitionRef.current = false
 }
    }
  }, [])


// The countdown and both "stop after..." modes end the same way: silence, then forget the timer.
 const stopForSleep = useCallback(() => {
 if (youtubeRef.current) void window.leafy?.yt?.('pause')
 engine.pause()
 setPlaying(false)
 setSleepAt(null)
 setSleepMinutes(null)
 setSleepMode(null)
 }, [])

 // True when the song that just ended is the last one the queue will play.
 const atQueueEnd = useCallback(() => {
 const track = currentRef.current
 const order = orderRef.current.length > 0 ? orderRef.current : queueRef.current
 if (!track || order.length === 0) return true
 return order[order.length - 1]?.id === track.id
 }, [])


  const goTo = useCallback((direction: 1 | -1, transition: 'auto' | 'manual' = 'manual') => {
 const track = currentRef.current
 const list = queueRef.current
 const order = orderRef.current.length > 0 ? orderRef.current : list
 if (!track || order.length === 0) return
 const index = order.findIndex((item) => item.id === track.id)
 if (index < 0) {
 void playAt(list[0] ?? track)
 return
 }
 if (direction === 1 && sleepModeRef.current === 'album' && index === order.length - 1) {
 // "Until the end of the queue" ends here, and the mode ends with it: a later click
 // must not stop the music again on somebody else queue boundary.
 stopForSleep()
 return
 }
 if (repeatRef.current === 'off' && direction === 1 && index === order.length - 1) {
 // The last track of the queue can live in the YouTube window, where pause() on the
 // engine would leave it playing while the bar claims silence.
 if (youtubeRef.current) void window.leafy?.yt?.('pause')
 engine.pause()
 setPlaying(false)
 return
 }
 const nextIndex = (index + direction + order.length) % order.length
 const target = order[nextIndex]
 if (target) void playAt(target, undefined, undefined, transition)
 }, [playAt, stopForSleep])

// The media element and the last-second watchdog below both come through here, so a
// half-finished source can never slip past the sleep timer or repeat-one.
const handleTrackEnd = useCallback(() => {
if (transitionRef.current) return
if (sleepModeRef.current === 'track' || (sleepModeRef.current === 'album' && atQueueEnd())) {
void stopForSleep()
return
}
if (repeatRef.current === 'one') {
const track = currentRef.current
if (track) void playAt(track)
return
}
goTo(1)
}, [goTo, playAt, stopForSleep, atQueueEnd])

useEffect(() => {
engine.onEnded = handleTrackEnd
return () => { engine.onEnded = null }
}, [handleTrackEnd])

// A stream that freezes exactly on its final sample leaves the element claiming it is still
// playing, so neither "ended" nor the last second ever arrives. Real time decides here, not
// media time, and the tab being asleep only delays the check that finds it.
useEffect(() => {
  if (!playing || youtubeVideo) return
  const timer = window.setInterval(() => {
    if (!engine.watching()) return
    const total = durationRef.current
    if (!total || transitionRef.current || !playingRef.current) return
    if (engine.position() < total - 0.5) return
    if (engine.silentFor() < 1.6) return
    handleTrackEnd()
  }, 400)
  return () => window.clearInterval(timer)
}, [playing, youtubeVideo, handleTrackEnd])

// Start the next song slightly before this one ends so the engine can crossfade the two.
// Without this the old source would hit zero and only then would the next lookup begin.
useEffect(() => {
 if (!playing || youtubeVideo) return
 const tick = () => {
 if (transitionRef.current || !engine.isPlaying()) return
 const total = durationRef.current
 if (!total) return
 const left = total - engine.position()
 const fade = crossfadeRef.current
 if (fade <= 0) return
 if (left <= 0 || left > fade + 0.2) return
 // "Stop after this track" has to hear the real end, not a crossfade into the next song.
 if (sleepModeRef.current === 'track' || (sleepModeRef.current === 'album' && atQueueEnd())) return
 const track = currentRef.current
 if (!track || repeatRef.current === 'one') return
 const order = orderRef.current
 const index = order.findIndex((item) => item.id === track.id)
 if (index < 0) return
 if (repeatRef.current === 'off' && index === order.length - 1) return
 // A YouTube video plays in its own window and cannot overlap the engine, so let the song
 // finish instead of cutting it four seconds early to make room.
 const upcoming = order[index + 1] ?? (repeatRef.current === 'all' ? order[0] : undefined)
 if (upcoming?.source === 'youtube') return
 transitionRef.current = true
 goTo(1, 'auto')
 }
 const timer = window.setInterval(tick, 250)
 return () => window.clearInterval(timer)
}, [playing, youtubeVideo, goTo, atQueueEnd])

  // The YouTube window is a separate page, so its clock arrives over IPC once a second. The bar
  // reads ytClock directly; React state changes only when the duration or the play state really
  // differs, which keeps the footer as quiet as it is for engine tracks.
  useEffect(() => {
    if (!youtubeVideo) return
    let alive = true
    const tick = async () => {
      const answer = await window.leafy?.yt?.('state') as { ok?: boolean; value?: YouTubeState } | undefined
      if (!alive || !answer) return
      if (answer.ok === false) {
        // The user closed the YouTube window: the player must not keep pretending it is playing.
        youtubeRef.current = null
        ytEndedRef.current = null
        resetYtClock()
        setYouTubeVideo(null)
        setPlaying(false)
 failedRef.current = currentRef.current?.id ?? null
        return
      }
      const state = answer.value
      if (!state) return
 const actualVideoId = typeof state.videoId === 'string' ? state.videoId : ''
 if (actualVideoId && youtubeVideo && actualVideoId === youtubeVideo) {
 ytSeenRef.current = youtubeVideo
 } else if (actualVideoId && youtubeVideo && ytSeenRef.current === youtubeVideo) {
 // YouTube can navigate to its own autoplay suggestion before the next poll. The song
 // ended; an unrelated video must never stand in for it.
 const now = Date.now()
 if (now - ytRecoverRef.current < 2500) return
 ytRecoverRef.current = now
 if (repeatRef.current === 'one') {
 resetYtClock()
 ytClock.duration = durationRef.current
 ytEndedRef.current = youtubeVideo
 setPlaying(true)
 void window.leafy?.yt?.('open', { videoId: youtubeVideo })
 } else {
 const track = currentRef.current
 const list = queueRef.current
 const index = track ? list.findIndex((item) => item.id === track.id) : -1
 if (repeatRef.current === 'off' && index === list.length - 1) {
 youtubeRef.current = null
 ytSeenRef.current = null
 ytEndedRef.current = null
 resetYtClock()
 setYouTubeVideo(null)
 setPlaying(false)
 failedRef.current = track?.id ?? null
 void window.leafy?.yt?.('close')
 } else {
 goTo(1)
 }
 }
 return
 }
 if (state.blocked) {
        // YouTube switched to its sign-in wall after playback had started (or a direct YouTube
        // track opened onto it). Silence plus a lie is worse than the warning.
        const failed = currentRef.current
        youtubeRef.current = null
        ytEndedRef.current = null
        resetYtClock()
        setYouTubeVideo(null)
        setPlaying(false)
        void window.leafy?.yt?.('close')
        if (failed) setPlayError(failed.id)
        return
      }
      if (state.failed && ytEndedRef.current !== youtubeVideo) {
        // The page itself says the video is not available (dropped, private, blocked). Turning
        // that into a skip right away keeps the queue moving instead of the bar sitting on 0:00.
        ytEndedRef.current = youtubeVideo
        youtubeRef.current = null
        resetYtClock()
        setYouTubeVideo(null)
        setPlaying(false)
        void window.leafy?.yt?.('close')
        goTo(1)
        return
      }
      setYtClock(Number(state.time) || 0, !state.paused)
      const level = Number(state.volume)
      // The video element appears a moment after the window opens, so the first volume command can
      // miss it. Re-asserting the slider level here also clears YouTube's own mute state.
      if ((state.muted && volumeRef.current > 0) || (Number.isFinite(level) && Math.abs(level - volumeRef.current) > 0.02)) {
        void window.leafy?.yt?.('volume', { value: volumeRef.current })
      }
 const rate = Number(state.rate)
 // A freshly loaded video starts at 1x: re-assert the chosen speed on every poll.
 if (Number.isFinite(rate) && Math.abs(rate - playbackRateRef.current) > 0.01) {
 void window.leafy?.yt?.('rate', { rate: playbackRateRef.current })
 }
      const length = Number(state.duration)
      if (Number.isFinite(length) && length > 0) {
        ytClock.duration = length
        if (Math.abs(length - durationRef.current) > 1) setDuration(length)
      }
      setPlaying(!state.paused)
      if (state.ended && ytEndedRef.current !== youtubeVideo) {
        ytEndedRef.current = youtubeVideo
        // Repeat-one is normally handled by the engine; a YouTube video has no engine, so it
        // restarts in place instead of skipping to the next song.
        if (repeatRef.current === 'one') {
          void window.leafy?.yt?.('seek', { seconds: 0 })
          void window.leafy?.yt?.('play')
          setYtClock(0, true)
          ytEndedRef.current = null
          setPlaying(true)
        } else {
          goTo(1)
        }
      }
    }
    void tick()
    const timer = window.setInterval(tick, 1000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [youtubeVideo, goTo])

  // The volume slider drives the engine's gain; the YouTube window has its own <video> volume.
  useEffect(() => {
    if (!youtubeVideo) return
    void window.leafy?.yt?.('volume', { value: persisted.volume })
  }, [persisted.volume, youtubeVideo])

 useEffect(() => {
 if (!youtubeVideo) return
 void window.leafy?.yt?.('rate', { rate: persisted.playbackRate })
 }, [persisted.playbackRate, youtubeVideo])
  const artistNameRef = useRef<string | null>(null)
  const catalogRequests = useRef(new Map<string, Promise<ArtistCatalog | null>>())

  const requestArtist = useCallback((name: string) => {
    const key = name.trim().toLowerCase()
    artistNameRef.current = name
    setArtistLoading(true)
    setArtistFailed([])
    const running = catalogRequests.current.get(key)
    if (running) {
      void running.then((catalog) => {
        if (catalog && artistNameRef.current?.trim().toLowerCase() === key) setArtistCatalog(catalog)
      })
      return
    }
    setArtistCatalog(null)
    const prepare = async () => {
 const next = { ...credentialsRef.current }
 if (!next.soundcloud) next.soundcloud = (await getSoundcloudClientId()) ?? ''
 return fetchArtistCatalog(name, next)
 }
 const request = prepare()
      .then((catalog) => {
        if (artistNameRef.current?.trim().toLowerCase() === key) {
          setArtistCatalog(catalog)
          setArtistFailed(catalog.failed)
        }
        return catalog
      })
      .catch(() => {
        if (artistNameRef.current?.trim().toLowerCase() === key) setArtistFailed(['itunes'])
        return null
      })
      .finally(() => {
        catalogRequests.current.delete(key)
        setArtistLoading(false)
      })
    catalogRequests.current.set(key, request)
    void request
  }, [])

  const togglePlay = useCallback(() => {
    const track = currentRef.current
    if (!track) {
      // CATALOG is intentionally empty in a real-source build; the old fallback handed
      // undefined to playAt and crashed on track.artworkUrl. Use whatever the user already has.
      const fallback = queueRef.current[0] ?? orderRef.current[0] ?? Object.values(persisted.tracks)[0]
      if (fallback) void playAt(fallback)
      return
    }
    if (track.source === 'youtube' && !youtubeRef.current) {
 void playAt(track)
 return
 }
 if (youtubeRef.current) {
      setPlaying((prev) => {
        void window.leafy?.yt?.(prev ? 'pause' : 'play')
        return !prev
      })
      return
    }
    if (engine.isPlaying()) {
      engine.pause()
      setPlaying(false)
    } else if (failedRef.current === track.id) {
      // The stream failed last time: pressing play retries the whole lookup, not the dead element.
      failedRef.current = null
      void playAt(track)
    } else {
      void engine.resume(track)
        .then(() => {
          setPlaying(true)
        })
        .catch(() => {
          setPlaying(false)
          // The element may point at a blob URL that was revoked or trimmed while the track
          // was paused. Do not turn that into "no stream": resolve the track again from the
          // cache or the network and let the normal fallback chain decide.
          failedRef.current = track.id
          setPlayError(null)
          void playAt(track)
        })
    }
}, [playAt, playing])

  // One count per second of real playback. A play is recorded only once the song has actually been
  // heard for a while (30 s, or half of a short track), so skipping through a queue no longer turns
  // into hours of "listening time". Time is flushed in batches to keep localStorage writes cheap.
  useEffect(() => {
    if (!playing) return
    let unsaved = 0
    const timer = window.setInterval(() => {
      listenSecondsRef.current += 1
      unsaved += 1
      const track = currentRef.current
      const session = listenSessionRef.current
      if (track && session && session.trackId === track.id) session.seconds += 1
      if (track && playQualifiedRef.current !== track.id) {
        const total = durationRef.current || track.duration || 0
        const threshold = Math.min(30, Math.max(8, total * 0.5))
        let position = 0
        try { position = youtubeRef.current ? ytPosition() : engine.position() } catch { position = 0 }
        if (position >= threshold) {
          playQualifiedRef.current = track.id
          if (session && session.trackId === track.id && !session.logged) {
            session.logged = true
            const event: ListenEvent = {
              id: session.id,
              trackId: track.id,
              at: session.at,
              seconds: session.seconds,
              count: 1,
            }
            setPersisted((prev) => rememberListen(rememberPlay(prev, track), event))
          } else {
            setPersisted((prev) => rememberPlay(prev, track))
          }
        }
      }
      if (unsaved >= 10) {
        unsaved = 0
        setPersisted((prev) => {
          const next = { ...prev, listenSeconds: listenSecondsRef.current }
          if (!session?.logged) return next
          return rememberListen(next, {
            id: session.id,
            trackId: session.trackId,
            at: session.at,
            seconds: session.seconds,
            count: 1,
          })
        })
      }
    }, 1000)
    return () => {
      window.clearInterval(timer)
      setPersisted((prev) => {
        const next = { ...prev, listenSeconds: listenSecondsRef.current }
        const session = listenSessionRef.current
        if (!session?.logged) return next
        return rememberListen(next, {
          id: session.id,
          trackId: session.trackId,
          at: session.at,
          seconds: session.seconds,
          count: 1,
        })
      })
    }
  }, [playing])

  const seek = useCallback((seconds: number) => {
    const track = currentRef.current
    if (!track) return
    if (youtubeRef.current) {
      setYtClock(seconds)
      void window.leafy?.yt?.('seek', { seconds })
    } else {
      engine.seek(track, seconds)
    }
    // The lyric panel deliberately does not re-render with the playback clock. Tell it about a
    // jump so a paused seek moves the highlight at once instead of waiting for the next timer.
    announceSeek()
  }, [])

  // A sleep timer fades the last few seconds instead of cutting the sound off, which is the whole
  // point of falling asleep to it. The fade starts early enough to end exactly on the deadline.
  useEffect(() => {
    if (!sleepAt) return
    let started = false
    const tick = () => {
      const left = sleepAt - Date.now()
      if (left > 6000 || started) return
      started = true
      window.clearInterval(timer)
      if (youtubeRef.current) {
        // The YouTube window never goes through the engine, so a fade there would silence nothing.
        void window.leafy?.yt?.('pause')
        setPlaying(false)
        setSleepAt(null)
 setSleepMode(null)
        setSleepMinutes(null)
        return
 }
 void engine.fadeOut(Math.max(0.4, left / 1000)).then(() => {
 engine.pause()
 setPlaying(false)
 setSleepAt(null)
 setSleepMinutes(null)
 setSleepMode(null)
 })
    }
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [sleepAt])

  // Ad-hoc queue requests sit in both the visible queue and the walk order, so switching shuffle
 // later cannot silently lose them. A duplicate is moved rather than added twice.
 const enqueue = useCallback((tracks: Track[], where: 'next' | 'last') => {
 const current = currentRef.current
 const incoming = tracks.filter((track, index) =>
 track.id !== current?.id && tracks.findIndex((item) => item.id === track.id) === index,
 )
 if (incoming.length === 0) return
 const ids = new Set(incoming.map((track) => track.id))
 let order = orderRef.current.filter((item) => !ids.has(item.id))
 let queueList = queueRef.current.filter((item) => !ids.has(item.id))
 if (where === 'next') {
 const at = current ? order.findIndex((item) => item.id === current.id) : -1
 order = at >= 0
 ? [...order.slice(0, at + 1), ...incoming, ...order.slice(at + 1)]
 : [...incoming, ...order]
 const queueAt = current ? queueList.findIndex((item) => item.id === current.id) : -1
 queueList = queueAt >= 0
 ? [...queueList.slice(0, queueAt + 1), ...incoming, ...queueList.slice(queueAt + 1)]
 : [...incoming, ...queueList]
 } else {
 order = [...order, ...incoming]
 queueList = [...queueList, ...incoming]
 }
 queueRef.current = queueList
 orderRef.current = order
 setQueue(queueList)
 setPlayOrder(order)
 }, [])

 // A move is expressed relative to another row, not an absolute index. Shuffle keeps
 // playOrder and queue in different orders; the same instruction must work for both.
 const moveInQueue = useCallback((id: string, beforeId: string | null) => {
 const current = currentRef.current
 if (current?.id === id || id === beforeId) return
 let changed = false
 const move = (list: Track[]) => {
 const from = list.findIndex((item) => item.id === id)
 if (from < 0) return list
 const without = [...list.slice(0, from), ...list.slice(from + 1)]
 const to = beforeId === null
 ? without.length
 : without.findIndex((item) => item.id === beforeId)
 if (to < 0) return list
 const moved = [...without.slice(0, to), list[from], ...without.slice(to)]
 if (moved.every((item, index) => item === list[index])) return list
 changed = true
 return moved
 }
 const queueList = move(queueRef.current)
 const order = move(orderRef.current)
 if (!changed) return
 queueRef.current = queueList
 orderRef.current = order
 setQueue(queueList)
 setPlayOrder(order)
 }, [])

 const removeFromQueue = useCallback((id: string) => {
 const current = currentRef.current
 if (current?.id === id) return
 const queueList = queueRef.current.filter((item) => item.id !== id)
 const order = orderRef.current.filter((item) => item.id !== id)
 queueRef.current = queueList
 orderRef.current = order
 setQueue(queueList)
 setPlayOrder(order)
 }, [])

 const clearQueue = useCallback(() => {
 const current = currentRef.current
 const queueList = current ? [current] : []
 queueRef.current = queueList
 orderRef.current = queueList
 setQueue(queueList)
 setPlayOrder(queueList)
 }, [])

const sortQueue = useCallback((mode: QueueSort) => {
  const current = currentRef.current
  const list = queueRef.current
  // Shuffle already owns the walk order; sorting it would silently turn the shuffle into a lie.
  if (!current || list.length < 2 || shuffleRef.current || smartShuffleRef.current) return
  const collator = new Intl.Collator(persisted.locale === 'ru' ? 'ru-RU' : 'en-US', {
    sensitivity: 'base', numeric: true,
  })
  const byTitle = (a: Track, b: Track) => collator.compare(a.title, b.title) || collator.compare(a.artist, b.artist)
  const byArtist = (a: Track, b: Track) => collator.compare(a.artist, b.artist) || collator.compare(a.title, b.title)
  const byDuration = (a: Track, b: Track) => {
    const left = a.duration > 0 ? a.duration : Number.MAX_SAFE_INTEGER
    const right = b.duration > 0 ? b.duration : Number.MAX_SAFE_INTEGER
    return left - right || byTitle(a, b)
  }
  const compare = mode === 'title' ? byTitle : mode === 'artist' ? byArtist : byDuration
  const at = list.findIndex((item) => item.id === current.id)
  const played = at >= 0 ? list.slice(0, at) : []
  const rest = (at >= 0 ? list.slice(at + 1) : list.filter((item) => item.id !== current.id)).sort(compare)
  // With repeat-all the panel wraps around; putting the current row first makes every other
  // row part of one sorted run. Without it, already played rows stay above the current one.
  const next = repeatRef.current === 'all'
    ? [current, ...list.filter((item) => item.id !== current.id).sort(compare)]
    : [...played, current, ...rest]
  queueRef.current = next
  orderRef.current = next
  setQueue(next)
  setPlayOrder(next)
}, [persisted.locale])

const closeYouTube = useCallback(() => {
    youtubeRef.current = null
    ytEndedRef.current = null
    resetYtClock()
    setYouTubeVideo(null)
    setPlaying(false)
    void window.leafy?.yt?.('close')
  }, [])

  const resolveTrack = useCallback(
    (id: string) => persisted.tracks[id] ?? catalogTrack(id),
    [persisted.tracks],
  )

  const known = useMemo(() => mergeTracks(Object.values(persisted.tracks)), [persisted.tracks])

 const historyTracks = useMemo(
 () => persisted.history.map(resolveTrack).filter((track): track is Track => Boolean(track)),
 [persisted.history, resolveTrack],
 )

  const syncNavBounds = useCallback(() => {
 setNavBounds({ back: navIndexRef.current > 0, forward: navIndexRef.current < navStackRef.current.length - 1 })
}, [])

const pushNav = useCallback((entry: NavEntry) => {
 const stack = navStackRef.current
 const at = navIndexRef.current
 const head = stack[at]
 if (head && head.view === entry.view && head.playlistId === entry.playlistId && head.artistName === entry.artistName) return
 const trimmed = stack.slice(0, at + 1)
 trimmed.push(entry)
 const capped = trimmed.slice(-50)
 navStackRef.current = capped
 navIndexRef.current = capped.length - 1
 syncNavBounds()
}, [syncNavBounds])

const applyNav = useCallback((entry: NavEntry) => {
 playlistIdRef.current = entry.playlistId
 setPlaylistId(entry.playlistId)
 artistNameRef.current = entry.artistName
 setArtistName(entry.artistName)
 setViewState(entry.view)
 if (entry.view === 'artist' && entry.artistName) {
 setArtistCatalog(null)
 setArtistFailed([])
 requestArtist(entry.artistName)
 }
}, [requestArtist])

const setView = useCallback((next: View) => {
 if (next === viewRef.current) return
 setViewState(next)
 pushNav({
 view: next,
 playlistId: next === 'playlist' ? playlistIdRef.current : null,
 artistName: next === 'artist' ? artistNameRef.current : null,
 })
}, [pushNav])

// Back and Forward walk the trail; they never push, so the arrows stay usable in both directions.
const goBack = useCallback(() => {
 if (navIndexRef.current <= 0) return
 navIndexRef.current -= 1
 applyNav(navStackRef.current[navIndexRef.current])
 syncNavBounds()
}, [applyNav, syncNavBounds])

const goForward = useCallback(() => {
 const stack = navStackRef.current
 if (navIndexRef.current >= stack.length - 1) return
 navIndexRef.current += 1
 applyNav(stack[navIndexRef.current])
 syncNavBounds()
}, [applyNav, syncNavBounds])

const value: StoreValue = {
    locale: persisted.locale,
    setLocale: (locale) => setPersisted((prev) => ({ ...prev, locale })),
    t: (key, vars) => translate(persisted.locale, key, vars),
    view,
 setView,
 canGoBack: navBounds.back,
 canGoForward: navBounds.forward,
 goBack,
 goForward,
 playlistId,
    liked: persisted.liked,
    isLiked: (id) => persisted.liked.includes(id),
    // The snapshot travels with the like: without it a source track could never come back later.
    toggleLike: (id, track) => setPersisted((prev) => {
      const base = track ? withTrack(prev, track) : prev
      return {
        ...base,
        liked: base.liked.includes(id)
          ? base.liked.filter((item) => item !== id)
          : [id, ...base.liked],
      }
    }),
    trackById: resolveTrack,
    knownTracks: known,
    playlists: persisted.playlists,
    createPlaylist: (name) => {
      const id = `pl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const clean = name.trim() || 'Leafy mix'
      setPersisted((prev) => ({
        ...prev,
        playlists: [...prev.playlists, { id, name: clean, trackIds: [], createdAt: Date.now() }],
      }))
      return id
    },
    renamePlaylist: (id, name) => setPersisted((prev) => ({
      ...prev,
      playlists: prev.playlists.map((item) => (item.id === id ? { ...item, name: name.trim() || item.name } : item)),
    })),
 setPlaylistCover: (id, cover) => setPersisted((prev) => ({
 ...prev,
 playlists: prev.playlists.map((item) => {
 if (item.id !== id) return item
 if (!cover) {
 const next = { ...item }
 delete next.cover
 return next
 }
 return { ...item, cover }
 }),
 })),
    deletePlaylist: (id) => setPersisted((prev) => ({
      ...prev,
      playlists: prev.playlists.filter((item) => item.id !== id),
    })),
    // A track can live in any number of playlists at once, so this is a toggle per playlist, not a move.
    toggleTrackInPlaylist: (id, track) => setPersisted((prev) => {
      const base = withTrack(prev, track)
      return {
        ...base,
        playlists: base.playlists.map((item) => {
          if (item.id !== id) return item
          return {
            ...item,
            trackIds: item.trackIds.includes(track.id)
              ? item.trackIds.filter((trackId) => trackId !== track.id)
              : [...item.trackIds, track.id],
          }
        }),
      }
    }),
    addTracksToPlaylist: (id, tracks) => setPersisted((prev) => {
      // Reserve every incoming id before the track map is trimmed: withTrack keeps ids that are
      // already in a playlist, and a bulk import adds all of them at once.
      const reserved: Persisted = {
        ...prev,
        playlists: prev.playlists.map((item) => {
          if (item.id !== id) return item
          const ids = new Set(item.trackIds)
          for (const track of tracks) ids.add(track.id)
          return { ...item, trackIds: [...ids] }
        }),
      }
      return tracks.reduce(withTrack, reserved)
    }),
 openPlaylist: (id) => {
 playlistIdRef.current = id
 setPlaylistId(id)
 setViewState('playlist')
 pushNav({ view: 'playlist', playlistId: id, artistName: null })
 },
 followedArtists: persisted.artists,
 isArtistFollowed: (name) => persisted.artists.some((item) => item.trim().toLowerCase() === name.trim().toLowerCase()),
 toggleArtist: (name) => setPersisted((prev) => {
 const key = name.trim().toLowerCase()
 const has = prev.artists.some((item) => item.trim().toLowerCase() === key)
 return {
 ...prev,
 artists: has ? prev.artists.filter((item) => item.trim().toLowerCase() !== key) : [...prev.artists, name],
 }
 }),
 artistName,
 openArtist: (name) => {
 const clean = name.trim()
 if (!clean) return
 const same = view === 'artist' && artistName?.trim().toLowerCase() === clean.toLowerCase()
 // Clicking the artist who is already open is the shortest way back.
 if (same) { goBack(); return }
 setPlaylistId(playlistIdRef.current)
 setArtistName(clean)
 setArtistCatalog(null)
 setArtistFailed([])
 setViewState('artist')
 pushNav({ view: 'artist', playlistId: playlistIdRef.current, artistName: clean })
 requestArtist(clean)
 },
 backFromArtist: () => goBack(),

    togglePlaylistRepeat: (id) => setPersisted((prev) => {
      const target = prev.playlists.find((item) => item.id === id)
      if (!target) return prev
      const next = !target.repeat
      return {
        ...prev,
        repeat: next ? 'all' : prev.repeat === 'all' ? 'off' : prev.repeat,
        playlists: prev.playlists.map((item) => (item.id === id ? { ...item, repeat: next } : item)),
      }
    }),
    artistCatalog,
    artistLoading,
    artistFailed,
    loadArtistCatalog: requestArtist,
    plays: persisted.plays,
    listenSeconds: persisted.listenSeconds,
    listenEvents: persisted.listenEvents,
 history: historyTracks,
 clearHistory: () => setPersisted((prev) => ({ ...prev, history: [] })),
 waveHidden: persisted.waveHidden,
 waveHiddenArtists: persisted.waveHiddenArtists,
 dislikeTrack: (track) => setPersisted((prev) => ({
   ...prev,
   waveHidden: [track.id, ...prev.waveHidden.filter((id) => id !== track.id)].slice(0, 300),
 })),
 hideArtistFromWave: (track) => setPersisted((prev) => {
   const artist = primaryArtist(track).trim().toLowerCase()
   return {
     ...prev,
     waveHidden: [track.id, ...prev.waveHidden.filter((id) => id !== track.id)].slice(0, 300),
     waveHiddenArtists: artist
       ? [artist, ...prev.waveHiddenArtists.filter((name) => name !== artist)].slice(0, 200)
       : prev.waveHiddenArtists,
   }
 }),
 restoreWaveHidden: () => setPersisted((prev) => ({ ...prev, waveHidden: [], waveHiddenArtists: [] })),
    current,
    currentId: current?.id ?? null,
    playing,
    loading,
    playError,
    duration,
    palette,
    volume: persisted.volume,
 playbackRate: persisted.playbackRate,
 eq: persisted.eq,
    preamp: persisted.preamp,
    shuffle: persisted.shuffle,
    smartShuffle: persisted.smartShuffle,
    repeat: persisted.repeat,
 searchSources: persisted.searchSources,
 setSearchSources: (ids) => setPersisted((prev) => ({ ...prev, searchSources: ids.slice(0, 4) })),
    queue,
 playOrder,
    query,
    setQuery,
    credentials: persisted.credentials,
    sourceStatus,
    setCredentials: (next) => setPersisted((prev) => ({ ...prev, credentials: { ...prev.credentials, ...next } })),
    setSourceStatus: (id, status) => setSourceStatusState((prev) => ({ ...prev, [id]: status })),
    playTrack: (track, list, shuffle) => { void playAt(track, list, shuffle) },
 playFromQueue: (track) => {
 // The panel shows the walk order, so that is the list the listener is choosing from.
 const walk = orderRef.current.length > 0 ? orderRef.current : queueRef.current
 void playAt(track, walk, false)
 },
 playQueue: () => {
 const walk = orderRef.current.length > 0 ? orderRef.current : queueRef.current
 const head = walk[0]
 if (head) void playAt(head, walk, false)
 },
 enqueue,
 moveInQueue,
 removeFromQueue,
 clearQueue,
  sortQueue,
    togglePlay,
    next: () => goTo(1),
    prev: () => goTo(-1),
    seek,
    setVolume: (volume) => setPersisted((prev) => ({ ...prev, volume })),
 setPlaybackRate: (value) => setPersisted((prev) => ({
 ...prev,
 playbackRate: Math.min(2, Math.max(0.5, value)),
 })),
  setEqBand: (index, bandValue) => setPersisted((prev) => {
      const eq = [...prev.eq]
      eq[index] = bandValue
      return { ...prev, eq }
    }),
    setEq: (values) => setPersisted((prev) => ({ ...prev, eq: values })),
    setPreamp: (preamp) => setPersisted((prev) => ({ ...prev, preamp })),
 toggleShuffle: () => {
 const next = !shuffleRef.current
 const smart = next ? smartShuffleRef.current : false
 shuffleRef.current = next
 smartShuffleRef.current = smart
 setPersisted((prev) => ({ ...prev, shuffle: next, smartShuffle: smart }))
 const track = currentRef.current
 if (track) {
 const order = buildOrder(queueRef.current, track, next, smart)
 orderRef.current = order
 setPlayOrder(order)
 }
 },
 toggleSmartShuffle: () => {
 const next = !smartShuffleRef.current
 smartShuffleRef.current = next
 if (next) shuffleRef.current = true
 setPersisted((prev) => ({ ...prev, smartShuffle: next, shuffle: next ? true : prev.shuffle }))
 const track = currentRef.current
 if (track) {
 const order = buildOrder(queueRef.current, track, true, next)
 orderRef.current = order
 setPlayOrder(order)
 }
 },
    cycleRepeat: () => setPersisted((prev) => ({
      ...prev,
      repeat: prev.repeat === 'off' ? 'all' : prev.repeat === 'all' ? 'one' : 'off',
    })),
    resetData: () => {
      localStorage.removeItem(STORAGE_KEY)
 clearSearchSnapshot()
 setQuery('')
      listenSecondsRef.current = 0
      listenSessionRef.current = null
      setPersisted(DEFAULTS)
      engine.stop()
      youtubeRef.current = null
      ytEndedRef.current = null
      resetYtClock()
      void window.leafy?.yt?.('close')
      setCurrent(null)
 setQueue(CATALOG)
 queueRef.current = CATALOG
 setPlayOrder(CATALOG)
 orderRef.current = CATALOG
 transitionRef.current = false
      setPlaying(false)
      setDuration(0)
      setPalette(null)
      setYouTubeVideo(null)
    },
    youtubeVideo,
    closeYouTube,sleepAt,
 sleepMinutes,
 sleep: { minutes: sleepMinutes, until: sleepAt, mode: sleepMode },
 crossfade: persisted.crossfade,
 streamPolicy: persisted.streamPolicy,
 setStreamSettings: (next) => {
 setPersisted((prev) => ({
 ...prev,
 ...(typeof next.crossfade === 'number' ? { crossfade: Math.min(5, Math.max(0, next.crossfade)) } : {}),
 ...(next.streamPolicy ? { streamPolicy: { ...prev.streamPolicy, ...next.streamPolicy } } : {}),
 }))
 },
    helpOpen,
    setHelpOpen,
 railCollapsed: persisted.railCollapsed,
 toggleRail: () => setPersisted((prev) => ({ ...prev, railCollapsed: !prev.railCollapsed })),
 artScale: persisted.artScale,
 setArtScale: (scale) => setPersisted((prev) => ({ ...prev, artScale: scale })),
 discordRpc: persisted.discordRpc,
 setDiscordRpc: (on) => setPersisted((prev) => ({ ...prev, discordRpc: on })),
 cachePlayed: persisted.cachePlayed,
 setCachePlayed: (on) => setPersisted((prev) => ({ ...prev, cachePlayed: on })),
 cacheLimitMb: persisted.cacheLimitMb,
 setCacheLimitMb: (value) => setPersisted((prev) => ({ ...prev, cacheLimitMb: Math.min(8192, Math.max(256, Math.round(value))) })),
 theme: persisted.theme,
 setTheme: (next) => setPersisted((prev) => ({ ...prev, theme: normalizeTheme({ ...prev.theme, ...next }) })),
    prewarm: (track) => warmStream(track, credentialsRef.current),
    searchNonce,
    requestSearch: () => setSearchNonce((value) => value + 1),
 setSleep: (minutes, mode = 'timer') => {
 if (minutes === null) {
 setSleepMinutes(null)
 setSleepAt(null)
 setSleepMode(null)
 return
 }
 // "Stop after this track" arms the mode; only a countdown gets a deadline.
 setSleepMinutes(mode === 'timer' ? minutes : null)
 setSleepAt(mode === 'timer' ? Date.now() + minutes * 60000 : null)
 setSleepMode(mode)
 },
  }

  // Remember the spot: a music player that forgets where it stopped is a player you restart by hand.
  useEffect(() => {
    const save = () => {
      const track = currentRef.current
      const duration = engine.getDuration()
      if (!track || track.source !== 'leefy' || duration <= 0) return
      const position = Math.round(engine.position())
      if (position < 1) return
      try {
        localStorage.setItem(RESUME_KEY, JSON.stringify({ id: track.id, position, duration: Math.round(duration) }))
      } catch { /* storage may be full or blocked */ }
    }
    if (!playing) { save(); return }
    const timer = window.setInterval(save, 5000)
    window.addEventListener('pagehide', save)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [playing])

  // Pick it up again after the first paint: the interface is already on screen, and nothing below
  // this point draws a frame. Playback stays paused — the app hands the spot back, not the play button.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (currentRef.current) return
      let saved: ResumePoint | null = null
      try { saved = JSON.parse(localStorage.getItem(RESUME_KEY) ?? 'null') as ResumePoint | null } catch { saved = null }
      if (!saved || typeof saved !== 'object') return
      const track = saved.id ? resolveTrack(saved.id) : undefined
      if (!track) return
      const duration = Number(saved.duration) > 0 ? Number(saved.duration) : track.duration
      const position = Math.min(Number(saved.position) || 0, Math.max(0, duration - 2))
      if (position < 1) return
      engine.restorePoint(position, duration)
      setPalette(artworkFor(track).palette)
      setCurrent(track)
      setDuration(duration)
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [])

  
  // Warm the SoundCloud web client id while the first screen is still being read. Resolving it
  // inside the first play added an IPC round-trip (and a web request) to click-to-first-sound.
  useEffect(() => {
    void getSoundcloudClientId().catch(() => undefined)
  }, [])

  // Hardware media keys. The handlers change identity on most renders, so the subscription keeps
  // one listener for the life of the window and reads the latest callbacks through a ref.
  const mediaKeys = useRef({ toggle: togglePlay, next: () => goTo(1), prev: () => goTo(-1) })
  mediaKeys.current = { toggle: togglePlay, next: () => goTo(1), prev: () => goTo(-1) }
  useEffect(() => {
    const off = window.leafy?.onMediaKey?.((command) => {
      if (command === 'next') mediaKeys.current.next()
      else if (command === 'prev') mediaKeys.current.prev()
      else mediaKeys.current.toggle()
    })
    return () => { if (off) off() }
  }, [])
 // Discord Rich Presence: one update when the track or the play state changes, a slow tick
 // for the progress bar. Discord accepts five updates per twenty seconds, so a faster beat
 // would only buy rate limiting.
 useEffect(() => {
 const bridge = window.leafy?.discord
 if (!bridge) return
 if (!persisted.discordRpc) {
 void bridge({ enabled: false })
 return
 }
 let lastKey = ''
 const push = (force: boolean) => {
 const track = currentRef.current
 if (!track) {
 if (force) void bridge({ enabled: true })
 return
 }
 const position = youtubeRef.current ? ytPosition() : engine.position()
 const key = track.id + '|' + (playingRef.current ? '1' : '0') + '|' + Math.floor(position / 10)
 if (!force && key === lastKey) return
 lastKey = key
 void bridge({
 enabled: true,
 title: track.title,
 artist: track.artist,
 album: track.album,
 cover: track.artworkUrl,
 playing: playingRef.current,
 position,
 duration: durationRef.current || track.duration,
 })
 }
 push(true)
 const timer = window.setInterval(() => push(false), 5000)
 return () => window.clearInterval(timer)
 }, [persisted.discordRpc, persisted.locale, current, playing])


  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext)
  if (!value) throw new Error('useStore must be used inside StoreProvider')
  return value
}
