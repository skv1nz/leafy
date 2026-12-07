import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { GENRES, GENRE_LABELS, type GenreKey } from '../data/genres'
import { tagLabel } from '../data/tags'
import { SOURCE_META, type SourceId, type Track } from '../data/types'
import type { TranslationKey } from '../i18n'
import { dedupeTracks, searchSources } from '../sources'
import { guessGenre, hasRealGenre } from '../sources/genre'
import { buildTaste, buildWave, pickAutoMood, waveQueries, type MoodKey, type WaveMode } from '../lib/wave'
import { formatCount } from '../lib/format'
import { Cover } from '../components/Cover'
import { Shelf } from '../components/Shelf'
import { TrackRow } from '../components/TrackRow'
import { IconPlay, IconPause, IconSpark } from '../components/Icons'
import { LikeButton } from '../components/LikeButton'
import { FeaturedCredit } from '../components/FeaturedCredit'
import { RecapSeasonCard } from '../components/RecapSeasonCard'
import { useWindowFocus } from '../lib/useFocus'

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

function loadWave(key: string, queries: string[], ids: SourceId[], credentials: ReturnType<typeof useStore>['credentials']): Promise<Track[]> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.tracks)
  const running = inflight.get(key)
  if (running) return running
  // Several branches are fetched at once and ranked together. If one source is slow or empty,
  // the others still grow a complete tree instead of the page falling back to local history.
  const task = Promise.all(queries.map((query) =>
    searchSources(query, credentials, ids)
      .then((result) => result.tracks)
      .catch(() => [] as Track[]),
  ))
    .then((groups) => dedupeTracks(groups.flat()).slice(0, 160))
    .then((tracks) => {
      cache.set(key, { at: Date.now(), tracks })
      pruneCache()
      return tracks
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}

export function DiscoverView() {
  const { t, locale, playTrack, currentId, playing, liked, history, plays, listenSeconds, knownTracks, setView, sourceStatus, credentials, searchSources: loadFrom } = useStore()
  const [mood, setMood] = useState<MoodKey>('auto')
  const [mode, setMode] = useState<WaveMode>('mix')
  const [genreFilter, setGenreFilter] = useState<GenreKey | null>(null)
  const [turn, setTurn] = useState(0)
  const [external, setExternal] = useState<Track[]>([])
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
    void loadWave(key, queryList, ids, credentials)
      .then((tracks) => {
        if (seqId !== seq.current) return
        // Remember what was just shown so the next branch can push it back instead of repeating it.
        setAvoided([...pool.map((track) => track.id), ...tracks.map((track) => track.id)].slice(-120))
        setExternal(tracks)
      })
      .catch((reason) => { if (seqId !== seq.current) return; setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { if (seqId === seq.current) setLoading(false) })
  }, [genreFilter, activeMood, queries, key, ids, credentials])

  useEffect(() => {
    reload()
    // Keyed by mood, genre, mode and turn on purpose: ordinary store changes must not trigger a
    // lookup. Ranking still follows likes and history because the local pool is read on render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // Platform rows without a real genre (YouTube says "pop" for everything) are guessed before the
  // genre filter and the ranking see them, otherwise a filter would drop half of a working wave.
  const pool = useMemo(() => dedupeTracks([...knownTracks, ...external]).map((track) => {
    if (hasRealGenre(track)) return track
    return { ...track, genre: guessGenre(track).genre }
  }), [knownTracks, external])
  const wave = useMemo(() => buildWave(genreFilter ? pool.filter((track) => track.genre === genreFilter) : pool, taste, {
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
  }), [pool, genreFilter, taste, activeMood, mode, liked, historyIds, turn, plays, avoided])

  const hero: Track | null = wave[0] ?? null
  const rest = hero ? wave.slice(1, 13) : []
  const heroPlaying = Boolean(hero && currentId === hero.id && playing)
  const heroGenre = hero ? GENRE_LABELS[hero.genre as GenreKey]?.[locale] ?? hero.genre : ''
  const reason = useMemo(() => {
    if (genreFilter) return t('discover.reasonGenre').replace('{genre}', GENRE_LABELS[genreFilter][locale])
    if (taste.topArtist) {
      return t('discover.reasonSeed')
        .replace('{artist}', taste.topArtist)
        .replace('{genre}', taste.topGenres[0] ? GENRE_LABELS[taste.topGenres[0]][locale] : '—')
    }
    if (mood === 'auto') return t('discover.reasonAuto')
    return t('discover.reasonMood')
  }, [genreFilter, mood, locale, t, taste])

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
                <button className="playbtn playbtn--wide" onClick={() => playTrack(hero, wave)}>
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
              <p>{loading ? t('discover.loading') : reason}</p>
              <button className="textbtn" onClick={() => setTurn((value) => value + 1)} disabled={loading}>{t('discover.again')}</button>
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

      {rest.length > 0 && <Shelf title={t('discover.waveTitle')} subtitle={reason} tracks={rest} size={148} />}

      <section className="split leafsplit">
        <div className="split__main">
          <header className="shelf__head">
            <div><h2 className="h2">{t('discover.next')}</h2><p className="shelf__sub">{t('discover.nextHint')}</p></div>
          </header>
          <div className="list">
            {wave.slice(13).map((track, index) => (
              <TrackRow key={track.id} track={track} index={index} queue={wave} showGenre />
            ))}
            {wave.length <= 13 && <p className="note">{t('discover.short')}</p>}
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
