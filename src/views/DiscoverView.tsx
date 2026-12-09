import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { GENRES, GENRE_LABELS, type GenreKey } from '../data/genres'
import { tagLabel } from '../data/tags'
import { SOURCE_META, type SourceId, type Track } from '../data/types'
import type { TranslationKey } from '../i18n'
import { dedupeTracks, searchSources } from '../sources'
import { guessGenre, hasRealGenre } from '../sources/genre'
import { buildTaste, buildWave, pickAutoMood, waveQueries, waveReasons, type MoodKey, type WaveMode } from '../lib/wave'
import { formatCount } from '../lib/format'
import { Cover } from '../components/Cover'
import { Shelf } from '../components/Shelf'
import { TrackRow } from '../components/TrackRow'
import { IconPlay, IconPause, IconSpark } from '../components/Icons'
import { LikeButton } from '../components/LikeButton'
import { FeaturedCredit } from '../components/FeaturedCredit'
import { RecapSeasonCard } from '../components/RecapSeasonCard'
import { useWindowFocus } from '../lib/useFocus'
import { usePrewarm } from '../lib/usePrewarm'

const MOODS: MoodKey[] = ['auto', 'calm', 'happy', 'sad', 'energy', 'night', 'focus']
const MODES: WaveMode[] = ['mix', 'familiar', 'new']
const MOOD_LABEL: Record<MoodKey, TranslationKey> = {
  auto: 'discover.mood.auto',
  calm: 'discover.mood.calm',
  happy: 'discover.mood.happy',
  sad: 'discover.mood.sad',
  energy: 'discover.mood.energy',
  night: 'discover.mood.night',
  focus: 'discover.mood.focus',
}
const MODE_LABEL: Record<WaveMode, TranslationKey> = {
  mix: 'discover.mode.mix',
  familiar: 'discover.mode.familiar',
  new: 'discover.mode.new',
}
const MODE_HINT: Record<WaveMode, TranslationKey> = {
  mix: 'discover.mode.mixHint',
  familiar: 'discover.mode.familiarHint',
  new: 'discover.mode.newHint',
}

// A page the listener returns to should not pay for the same lookup twice. The cache is
// module-level so navigation does not reset it; the TTL keeps a stale wave out of the hero.
const CACHE_TTL = 15 * 60 * 1000
const CACHE_LIMIT = 48
// Mood, character and genre belong to the listener, not to one mount of the page. Keeping them
// locally means a trip to Search and back, or a restart, continues the same branch instead of
// silently resetting the wave to "auto / mix / all".
const WAVE_PREFS_KEY = 'leafy.wave.v1'
type WavePrefs = { mood: MoodKey; mode: WaveMode; genre: GenreKey | null }
const MOOD_KEYS = new Set<MoodKey>(MOODS)
const MODE_KEYS = new Set<WaveMode>(MODES)
const GENRE_KEYS = new Set<string>(GENRES)
function loadWavePrefs(): WavePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(WAVE_PREFS_KEY) ?? 'null') as Partial<WavePrefs> | null
    return {
      mood: raw && MOOD_KEYS.has(raw.mood as MoodKey) ? raw.mood as MoodKey : 'auto',
      mode: raw && MODE_KEYS.has(raw.mode as WaveMode) ? raw.mode as WaveMode : 'mix',
      genre: raw && typeof raw.genre === 'string' && GENRE_KEYS.has(raw.genre) ? raw.genre as GenreKey : null,
    }
  } catch {
    return { mood: 'auto', mode: 'mix', genre: null }
  }
}
const initialWavePrefs = loadWavePrefs()
// The wave must open with music, not with a spinner. What resolves inside this window is ranked
// right away; the rest keeps loading and quietly extends the tree when it lands.
const WAVE_BUDGET_MS = 2200
const cache = new Map<string, { at: number; tracks: Track[] }>()
const inflight = new Map<string, Promise<Track[]>>()

function pruneCache(): void {
  if (cache.size <= CACHE_LIMIT) return
  const now = Date.now()
  for (const [key, hit] of cache) {
    if (now - hit.at >= CACHE_TTL) cache.delete(key)
  }
  // Map preserves insertion order, so the oldest surviving branches go first.
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/**
 * Load the wave for one branch. Resolves as soon as the first results are in — the page shows
 * music instead of a spinner — and calls `onGrow` later for every further batch, so slow sources
 * extend the tree without ever holding the first paint hostage.
 */
function loadWave(
  key: string,
  queries: string[],
  ids: SourceId[],
  credentials: ReturnType<typeof useStore>['credentials'],
  onGrow?: (tracks: Track[]) => void,
  onFirst?: (tracks: Track[]) => void,
): Promise<Track[]> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.tracks)
  const running = inflight.get(key)
  if (running) return running
  // Several branches are fetched at once and ranked together. If one source is slow or empty,
  // the others still grow a complete tree instead of the page falling back to local history.
  const batches: Track[][] = []
  const started = Date.now()
  const seen = new Set<string>()
  const publish = () => dedupeTracks(batches.flat()).slice(0, 160)
  const grow = (tracks: Track[]) => {
    let fresh = 0
    for (const track of tracks) {
      if (seen.has(track.id)) continue
      seen.add(track.id)
      fresh += 1
    }
    if (fresh === 0) return
    batches.push(tracks)
    const merged = publish()
    cache.set(key, { at: Date.now(), tracks: merged })
    pruneCache()
    if (onGrow && Date.now() - started > WAVE_BUDGET_MS) onGrow(merged)
  }
  // Every branch gets one deadline in total, not one per source: the answer is ranked as soon as
  // the first search returns, and anything still loading is awaited afterwards so it can grow the
  // tree instead of being dropped.
  const wanted = Date.now() + WAVE_BUDGET_MS
  const single = (query: string) => {
    const budget = Math.max(150, wanted - Date.now())
    return searchSources(query, credentials, ids, budget)
      .then((result) => result.tracks)
      .catch(() => [] as Track[])
  }
  const task = new Promise<Track[]>((resolve) => {
    const pending = queries.map((query) => single(query).then((tracks) => { grow(tracks); return tracks }))
    // The first query that answers with something worth ranking paints the wave; the rest follow.
    // A query that already answered with nothing still exposes the whole waiting period once
    // its peers are slow, so a branch of empty sources ends in the error state, not a spinner.
    void Promise.race([
      ...pending.map((p) => p.then((tracks) => (tracks.length > 0 ? tracks : null))),
      new Promise<null>((done) => setTimeout(() => done(null), WAVE_BUDGET_MS + 1200)),
    ]).then((tracks) => {
      const first = tracks ?? (queries.length === 1 ? publish() : [])
      if (first.length > 0) onFirst?.(publish())
      resolve(first)
    })
    void Promise.all(pending).then((groups) => {
      const complete = dedupeTracks(groups.flat()).slice(0, 160)
      if (complete.length > 0) resolve(complete)
    })
  }).finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}

export function DiscoverView() {
  const { t, locale, playTrack, currentId, playing, liked, history, plays, listenSeconds, knownTracks, setView, sourceStatus, credentials, searchSources: loadFrom, prewarm, waveHidden, waveHiddenArtists, dislikeTrack, hideArtistFromWave, restoreWaveHidden } = useStore()
  const [mood, setMood] = useState<MoodKey>(initialWavePrefs.mood)
  const [mode, setMode] = useState<WaveMode>(initialWavePrefs.mode)
  const [genreFilter, setGenreFilter] = useState<GenreKey | null>(initialWavePrefs.genre)
  const [turn, setTurn] = useState(0)
  const [external, setExternal] = useState<Track[]>([])
  // The wave of the branch being loaded, kept apart from the one on screen: the hero can show the
  // new title while the old tree is still standing, instead of blinking to a spinner.
  const [preview, setPreview] = useState<Track[]>([])
  const [avoided, setAvoided] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pulseRef = useRef<HTMLDivElement | null>(null)
  const focused = useWindowFocus()
  const seq = useRef(0)

  // The hero glow breathes four times a second instead of sixty: at this size every frame
  // repaints a large radial gradient, and the swell is far too slow to notice.
  useEffect(() => {
    const node = pulseRef.current
    if (!node) return
    if (!focused) {
      node.style.opacity = '0.75'
      return
    }
    const step = () => {
      const wave = 0.5 - 0.5 * Math.cos(((performance.now() % 9000) / 9000) * Math.PI * 2)
      node.style.opacity = (0.55 + 0.4 * wave).toFixed(3)
      node.style.transform = 'scale(' + (0.96 + 0.08 * wave).toFixed(4) + ')'
    }
    step()
    const timer = window.setInterval(step, 250)
    return () => window.clearInterval(timer)
  }, [focused])

  const historyIds = useMemo(() => history.map((track) => track.id), [history])
  const taste = useMemo(() => buildTaste(knownTracks, liked, historyIds, plays, listenSeconds), [knownTracks, liked, historyIds, plays, listenSeconds])
  const autoMood = useMemo(() => pickAutoMood(historyIds, knownTracks), [historyIds, knownTracks])
  const activeMood = mood === 'auto' ? autoMood : mood
  const enabled = useMemo<SourceId[]>(() => loadFrom.filter((id) => id === 'soundcloud' || id === 'youtube'), [loadFrom])
  const ids = enabled.length > 0 ? enabled : (['soundcloud'] as SourceId[])
  const queries = useMemo(() => waveQueries(activeMood, taste, turn, mode), [activeMood, taste, turn, mode])
  const key = activeMood + '|' + (genreFilter ?? 'all') + '|' + turn + '|' + mode

  const reload = useCallback(() => {
    const queryList = genreFilter
      ? [GENRE_LABELS[genreFilter].en + ' mix', GENRE_LABELS[genreFilter].en + ' ' + (activeMood === 'focus' ? 'instrumental' : 'music')]
      : queries
    const seqId = ++seq.current
    setLoading(true)
    setError(null)
    setPreview([])
    void loadWave(key, queryList, ids, credentials, (grown) => {
      // The rest of a slow source lands while the listener is already listening: extend the tree
      // instead of replacing it, so nothing under the cursor or in the queue jumps around.
      if (seqId !== seq.current) return
      setExternal((current) => dedupeTracks([...current, ...grown]).slice(0, 160))
    }, (first) => {
      if (seqId !== seq.current) return
      setPreview(first)
    })
      .then((tracks) => {
        if (seqId !== seq.current) return
        // Remember what was just shown so the next branch can push it back instead of repeating it.
        setAvoided([...pool.map((track) => track.id), ...tracks.map((track) => track.id)].slice(-120))
        // The whole branch is here now, so the provisional tree and its hero step aside.
        setPreview([])
        setExternal(tracks)
      })
      .catch((reason) => { if (seqId !== seq.current) return; setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { if (seqId === seq.current) setLoading(false) })
  }, [genreFilter, activeMood, queries, key, ids, credentials])

  useEffect(() => {
    try {
      localStorage.setItem(WAVE_PREFS_KEY, JSON.stringify({ mood, mode, genre: genreFilter }))
    } catch {
      // A full storage quota must never stop the wave from loading.
    }
  }, [mood, mode, genreFilter])

  useEffect(() => {
    reload()
    // Keyed by mood, genre, mode and turn on purpose: ordinary store changes must not trigger a
    // lookup. Ranking still follows likes and history because the local pool is read on render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // Platform rows without a real genre (YouTube says "pop" for everything) are guessed before the
  // genre filter and the ranking see them, otherwise a filter would drop half of a working wave.
  const pool = useMemo(() => dedupeTracks([...knownTracks, ...external])
    // iTunes only ever lends a thirty-second preview, and the wave must play songs, so its rows
    // never enter it; the store still keeps them as a playback fallback for other views.
    .filter((track) => track.source !== 'itunes')
    .map((track) => {
      if (hasRealGenre(track)) return track
      return { ...track, genre: guessGenre(track).genre }
    }), [knownTracks, external])
  const rank = useCallback((source: Track[]) => buildWave(genreFilter ? source.filter((track) => track.genre === genreFilter) : source, taste, {
    mood: activeMood,
    mode,
    liked,
    history: historyIds,
    turn,
    limit: 30,
    plays,
    // The previous branch stays in the local pool for a while; without this "again" would show
    // the same songs with a slightly different order.
    avoid: avoided,
    hidden: waveHidden,
    hiddenArtists: waveHiddenArtists,
  }), [genreFilter, taste, activeMood, mode, liked, historyIds, turn, plays, avoided, waveHidden, waveHiddenArtists])
  const wave = useMemo(() => rank(pool), [rank, pool])
  // The hero of the branch that is loading, ranked on its own results: the new title (and the
  // reason under it) can be on screen while the previous tree still stands, so a turn never
  // leaves an empty page, even when the first search is the only one that answers quickly.
  const fresh = useMemo(() => (preview.length > 0 ? rank(preview) : []), [preview, rank])

  // The tree on screen is one branch. Hero, shelf, rows and the queue all read from it, otherwise
  // pressing "again" could show a preview hero while the old branch stayed in the playback queue.
  const branch = fresh.length > 0 ? fresh : wave
  const hero: Track | null = branch[0] ?? null
  const rest = hero ? branch.slice(1, 13) : []
 usePrewarm(hero ? [hero, ...rest] : [], prewarm)
  const heroPlaying = Boolean(hero && currentId === hero.id && playing)
  const heroGenre = hero ? GENRE_LABELS[hero.genre as GenreKey]?.[locale] ?? hero.genre : ''
  // Name the signals behind this exact song, not the listener's all-time favourites. The old
  // copy could describe a GONE.Fludd track as a branch from another artist, which was simply false.
  const why = useMemo(() => {
    if (!hero) return ''
    return waveReasons(hero, taste, { mood: activeMood, mode, liked }).map((reason) => {
      if (reason.kind === 'artist') return t('discover.whyArtist').replace('{artist}', reason.artist)
      if (reason.kind === 'genre') return t('discover.whyGenre').replace('{genre}', GENRE_LABELS[reason.genre][locale])
      if (reason.kind === 'mood') return t('discover.whyMood').replace('{mood}', t(MOOD_LABEL[reason.mood]))
      if (reason.kind === 'liked') return t('discover.whyLiked')
      if (reason.kind === 'new') return t('discover.whyNew')
      if (reason.kind === 'source') return t('discover.whySource').replace('{source}', SOURCE_META[reason.source].label)
      return t('discover.whyTaste')
    }).join(' · ')
  }, [hero, taste, activeMood, mode, liked, locale, t])
  const branchNote = useMemo(() => {
    if (genreFilter) return t('discover.reasonGenre').replace('{genre}', GENRE_LABELS[genreFilter][locale])
    if (mood === 'auto') return t('discover.reasonAuto')
    return t('discover.reasonMood')
  }, [genreFilter, mood, locale, t])

  const stats = [
    { value: formatCount(taste.plays, locale), label: t('discover.statPlays') },
    { value: formatCount(taste.liked, locale), label: t('discover.statLiked') },
    { value: taste.minutes > 0 ? formatCount(taste.minutes, locale) + ' ' + t('discover.minShort') : '—', label: t('discover.statMinutes') },
    { value: taste.topGenres[0] ? GENRE_LABELS[taste.topGenres[0]][locale] : '—', label: t('discover.statGenre') },
  ]

  return (
    <div className="view view--discover leaf">
      <RecapSeasonCard />
      <section className={'leafhero' + (hero ? '' : ' leafhero--empty')}>
        {hero ? (
          <>
            <div className="leafhero__art">
              <Cover track={hero} size={248} radius={20} fluid />
              <div ref={pulseRef} className="leafhero__pulse" aria-hidden="true" />
            </div>
            <div className="leafhero__body">
              <span className="leafhero__eyebrow">
                <IconSpark size={15} />
                {t('discover.waveTitle')} · {t(MOOD_LABEL[activeMood])}
              </span>
              <h2 className="leafhero__title">{hero.title}</h2>
              <p className="leafhero__artist">{hero.artist}<FeaturedCredit track={hero} className="leafhero__feat" /></p>
              <p className="leafhero__meta">{heroGenre} · {hero.year} · {formatCount(hero.monthlyListeners ?? 0, locale)} {t('common.listeners')}</p>
              <div className="leafhero__actions">
                <button className="playbtn playbtn--wide" onClick={() => playTrack(hero, branch)}>
                  {heroPlaying ? <IconPause size={18} /> : <IconPlay size={18} />}
                  <span>{heroPlaying ? t('player.pause') : t('discover.playWave')}</span>
                </button>
                <LikeButton trackId={hero.id} track={hero} size={18} />
              </div>
              <div className="leafhero__tags">
                {hero.tags.slice(0, 4).map((tag) => <span className="tag tag--quiet" key={tag}>{tagLabel(tag, locale)}</span>)}
              </div>
            </div>
            <aside className="leafhero__why">
              <span className="leafhero__whyLabel">{t('discover.why')}</span>
              <p>{why}</p>
              <div className="leafhero__whyActions">
                {/* A turn never locks the button: the previous tree stays usable while the next loads. */}
                <button className="textbtn" onClick={() => setTurn((value) => value + 1)}>{t('discover.again')}</button>
                <button className="textbtn" onClick={() => dislikeTrack(hero)}>{t('discover.notForMe')}</button>
                <button className="textbtn" onClick={() => hideArtistFromWave(hero)}>{t('discover.hideArtist')}</button>
              </div>
            </aside>
          </>
        ) : (
          <div className="leafhero__emptybody">
            <span className="leafhero__eyebrow"><IconSpark size={15} />{t('discover.waveTitle')}</span>
            <h2 className="leafhero__title">{loading ? t('discover.loadingTitle') : t('discover.emptyTitle')}</h2>
            <p className="leafhero__emptytext">{error ? t('discover.error') : loading ? t('discover.loading') : t('discover.empty')}</p>
            <div className="leafhero__actions">
              <button className="playbtn playbtn--wide" onClick={() => (error && !loading ? setTurn((value) => value + 1) : setView('search'))}>
                <IconSpark size={18} />
                <span>{error ? t('discover.retry') : t('discover.findMusic')}</span>
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="leafpanel" aria-label={t('discover.tune')}>
        <div className="leafpanel__row">
          <span className="leafpanel__label">{t('discover.mood')}</span>
          <div className="chips chips--tiny">
            {MOODS.map((item) => (
              <button key={item} className={'chip' + (mood === item ? ' is-active' : '')} onClick={() => setMood(item)}>{t(MOOD_LABEL[item])}</button>
            ))}
          </div>
        </div>
        <div className="leafpanel__row">
          <span className="leafpanel__label">{t('discover.mode')}</span>
          <div className="chips chips--tiny">
            {MODES.map((item) => (
              <button key={item} className={'chip' + (mode === item ? ' is-active' : '')} onClick={() => setMode(item)} title={t(MODE_HINT[item])}>{t(MODE_LABEL[item])}</button>
            ))}
          </div>
          <button className="textbtn leafpanel__again" onClick={() => setTurn((value) => value + 1)} disabled={loading}>{loading ? t('discover.loadingShort') : t('discover.again')}</button>
        </div>
        <div className="leafpanel__row leafpanel__row--wrap">
          <span className="leafpanel__label">{t('discover.genre')}</span>
          <div className="chips chips--tiny">
            <button className={'chip' + (genreFilter === null ? ' is-active' : '')} onClick={() => setGenreFilter(null)}>{t('common.all')}</button>
            {GENRES.map((genre) => (
              <button key={genre} className={'chip' + (genreFilter === genre ? ' is-active' : '')} onClick={() => setGenreFilter(genreFilter === genre ? null : genre)}>{GENRE_LABELS[genre][locale]}</button>
            ))}
          </div>
        </div>
      </section>

      <div className="leafstats">
        {stats.map((stat) => (
          <div className="leafstat" key={stat.label}><strong>{stat.value}</strong><span>{stat.label}</span></div>
        ))}
      </div>

      {(waveHidden.length > 0 || waveHiddenArtists.length > 0) && (
        <div className="leafreset">
          <span>{t('discover.hidden')}</span>
          <button className="textbtn" onClick={restoreWaveHidden}>{t('discover.restoreHidden')}</button>
        </div>
      )}

      {rest.length > 0 && <Shelf title={t('discover.waveTitle')} subtitle={branchNote} tracks={rest} size={148} />}

      <section className="split leafsplit">
        <div className="split__main">
          <header className="shelf__head">
            <div><h2 className="h2">{t('discover.next')}</h2><p className="shelf__sub">{t('discover.nextHint')}</p></div>
          </header>
          <div className="list">
            {branch.slice(13).map((track, index) => (
              <TrackRow key={track.id} track={track} index={index} queue={branch} showGenre onDislike={() => dislikeTrack(track)} />
            ))}
            {branch.length <= 13 && <p className="note">{t('discover.short')}</p>}
          </div>
        </div>
        <aside className="split__side">
          <h2 className="h2">{t('discover.sources')}</h2>
          <div className="sourcecards">
            {(['soundcloud', 'youtube', 'spotify', 'yandex'] as const).map((id) => {
              const meta = SOURCE_META[id]
              const status = sourceStatus[id]
              return (
                <button key={id} className="sourcecard" onClick={() => setView(id === 'soundcloud' || id === 'youtube' ? 'search' : 'settings')}>
                  <span className="sourcecard__dot" style={{ background: meta.color }} />
                  <span className="sourcecard__name">{meta.label}</span>
                  <span className="sourcecard__state">
                    {status === 'ok' ? t('settings.connected') : status === 'fail' ? t('settings.failed') : id === 'soundcloud' ? t('settings.auto') : t('settings.untested')}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="note">{t('discover.sourceHint')}</p>
        </aside>
      </section>
    </div>
  )
}
