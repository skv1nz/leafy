import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../state/store'
import { useMediaQuery } from '../lib/useMediaQuery'
import { engine } from '../audio/engine'
import { activeLineIndex, lyricsFor } from '../data/lyrics'
import { ytPosition } from '../lib/ytClock'
import { fetchLyrics, geniusSearchUrl, type LyricsSource } from '../lib/lyricsRemote'
import type { LyricLine, Track } from '../data/types'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META } from '../data/types'
import { formatCount, formatTime } from '../lib/format'
import { Cover } from './Cover'
import { artworkFor } from '../lib/artwork'
import { paletteVars } from '../lib/color'
import { LikeButton } from './LikeButton'
import { IconDownload } from './Icons'
import { openDownload } from '../lib/downloadBus'
import { FeaturedCredit } from './FeaturedCredit'
import { primaryArtist } from '../lib/credits'
import { Visualizer } from './Visualizer'
import {
  IconSpark, IconSliders, IconExpand, IconClose, IconNext, IconPause, IconPlay, IconPrev,
  IconRepeat, IconShuffle, IconVolume, IconQueue, IconGrip,
} from './Icons'
import { useQueueReorder } from '../lib/useQueueReorder'
import { useQueueFilter } from '../lib/useQueueFilter'
import { QueueSearch } from './QueueSearch'
import { QueueSort } from './QueueSort'
import { useWindowFocus } from '../lib/useFocus'
import { SEEK_EVENT } from '../lib/seek'

type LyricRowProps = {
  text: string
  time: number
  active: boolean
  past: boolean
  lineMs: number
  elapsedMs: number
  playing: boolean
  onSeek: (time: number) => void
}

// Only the highlighted line matters here, so the panel re-renders when the line changes,
// not fourteen times a second with the playback clock. The timer sleeps until the next line
// boundary (capped at a second) instead of waking up six times a second forever.
function useActiveLine(
  lines: LyricLine[],
  active: boolean,
  ticking: boolean,
  readPosition: () => number,
  rate: number,
) {
  const [index, setIndex] = useState(0)
 // The interval must not restart when the clock reader changes identity; a ref keeps the
 // running timer pointed at the current source (audio element or the YouTube window).
 const clockRef = useRef(readPosition)
 clockRef.current = readPosition
 useEffect(() => {
 if (lines.length === 0) {
 setIndex(0)
 return
 }
 let current = activeLineIndex(lines, clockRef.current())
 setIndex(current)
 let stopped = false
 let timer = 0
 const sync = () => {
 const next = activeLineIndex(lines, clockRef.current())
 if (next === current) return
 current = next
 setIndex(next)
 }
 const schedule = () => {
 window.clearTimeout(timer)
 if (stopped || !active || !ticking || document.hidden) return
 const position = clockRef.current()
 const next = lines.find((line) => line.time > position + 0.02)
 if (!next) return
 // Speed changes how soon the next timestamp arrives. Stop at least once a second so a
 // stalled or resumed stream cannot leave the highlight behind for the rest of the song.
 const speed = Math.max(0.25, rate)
 const delay = Math.max(35, ((next.time - position) * 1000) / speed + 35)
 timer = window.setTimeout(() => {
 if (stopped) return
 sync()
 schedule()
 }, Math.min(1000, delay))
 }
 const onSeek = () => {
 if (stopped) return
 sync()
 schedule()
 }
 // A seek in pause used to need a 400 ms polling timer. One event moves the highlight now
 // and lets a paused player keep its timer completely switched off.
 window.addEventListener(SEEK_EVENT, onSeek)
 if (active && ticking) schedule()
 return () => {
 stopped = true
 window.clearTimeout(timer)
 window.removeEventListener(SEEK_EVENT, onSeek)
 }
 }, [lines, active, ticking, rate])
  return index
}

const LyricRow = memo(function LyricRow({ text, time, active, past, lineMs, elapsedMs, playing, onSeek }: LyricRowProps) {
  return (
    <button
      type="button"
      className={`lyrics__line${active ? ' is-active' : ''}${past ? ' is-past' : ''}`}
      data-active={active}
      data-playing={playing}
      style={{
        '--line-ms': `${lineMs}ms`,
        // A negative delay starts the timing rule where the playhead already is, so a late tick
        // does not make the line progress lag behind the voice.
        '--line-delay': `${-Math.min(elapsedMs, lineMs)}ms`,
      } as CSSProperties}
      onClick={() => onSeek(time)}
    >
      <span className="lyrics__text" data-text={text}>{text}</span>
    </button>
  )
})

type LyricsLinesProps = {
  lines: LyricLine[]
  activeIndex: number
  onSeek: (time: number) => void
  className?: string
  /** Current playhead in seconds, when the caller has one. Used to sync the highlight. */
  position?: number
  playing?: boolean
}

/**
 * The scrolling half of the lyrics panel. Scrolling is computed from bounding boxes instead of
 * offsetTop: .lyrics is not the offsetParent of a line, so offsetTop measured from the page and
 * every scrollTo landed at the very bottom — the text looked frozen while the song moved on.
 */
const LyricsLines = memo(function LyricsLines({ lines, activeIndex, onSeek, className = 'lyrics', position, playing = true }: LyricsLinesProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  // Someone who scrolls by hand wants to read that part; follow again after a few seconds.
  const holdUntil = useRef(0)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    const hold = () => { holdUntil.current = Date.now() + 6000 }
    element.addEventListener('wheel', hold, { passive: true })
    element.addEventListener('touchstart', hold, { passive: true })
    return () => {
      element.removeEventListener('wheel', hold)
      element.removeEventListener('touchstart', hold)
    }
  }, [])

  useEffect(() => {
    const element = ref.current
    if (!element || Date.now() < holdUntil.current) return
    const active = element.querySelector<HTMLElement>('[data-active="true"]')
    if (!active) return
    const box = element.getBoundingClientRect()
    const row = active.getBoundingClientRect()
    // Middle of the panel, not the top: the current line stays where the eye already is.
    const top = element.scrollTop + (row.top - box.top) - (box.height / 2 - row.height / 2)
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
    // Only a new active line scrolls. The caller rebuilds the array on every store update, and the
    // old dependency restarted a smooth scroll several times a second: the masked panel repainted
    // for the whole song, which was the single largest cost of playback.
  }, [activeIndex, lines.length])

  return (
    <div className={className} ref={ref} aria-live="off">
      {lines.map((line, index) => {
        const next = lines[index + 1]?.time ?? line.time + 8
        const lineMs = Math.max(600, Math.min(20000, (next - line.time) * 1000))
        const elapsedMs = index === activeIndex && position !== undefined
          ? Math.max(0, (position - line.time) * 1000)
          : 0
        return (
          <LyricRow
            key={`${line.time}-${index}`}
            text={line.text}
            time={line.time}
            active={index === activeIndex}
            past={index < activeIndex}
            lineMs={lineMs}
            elapsedMs={elapsedMs}
            playing={playing}
            onSeek={onSeek}
          />
        )
      })}
    </div>
  )
})

/**
 * The transport clock is the only thing that changes four times a second. Keeping it in a child
 * means the artwork, the lyric buttons and the queue do not reconcile on every tick.
 */
function FullProgress({ track, total, playing, onSeek }: { track: Track; total: number; playing: boolean; onSeek: (time: number) => void }) {
  const { t } = useStore()
  const focused = useWindowFocus()
  const [position, setPosition] = useState(0)
  const [remaining, setRemaining] = useState(false)

  useEffect(() => {
    const read = () => setPosition(track.source === 'youtube' ? ytPosition() : engine.position())
    read()
    if (!playing) return
    const timer = window.setInterval(() => {
      if (!document.hidden && focused) read()
    }, 400)
    return () => window.clearInterval(timer)
  }, [track.id, track.source, playing, focused])

  const shown = Math.max(0, Math.min(position, total || position))
  const label = remaining ? t('now.showElapsed') : t('now.showRemaining')

  return (
    <div className="lyrics-full__progress">
      <button
        type="button"
        className="lyrics-full__time lyrics-full__time--toggle"
        onClick={() => setRemaining((value) => !value)}
        aria-label={label}
        title={label}
      >
        {remaining ? `-${formatTime(Math.max(0, total - shown))}` : formatTime(shown)}
      </button>
      <input
        type="range"
        min={0}
        max={Math.max(1, Math.round(total))}
        step={1}
        value={Math.round(shown)}
        onChange={(event) => {
          const value = Number(event.target.value)
          setPosition(value)
          onSeek(value)
        }}
        aria-label={t('common.track')}
      />
      <span className="lyrics-full__time">{formatTime(total)}</span>
    </div>
  )
}

type LyricsFullProps = {
  track: Track
  lines: LyricLine[]
  activeIndex: number
  source: string | null
  status: 'idle' | 'loading' | 'done'
  empty: string
  onSeek: (time: number) => void
  onClose: () => void
  closeLabel: string
}

/** Full-window player: the artwork takes every pixel the window can give, lyrics sit beside it. */
function LyricsFull({ track, lines, activeIndex, source, status, empty, onSeek, onClose, closeLabel }: LyricsFullProps) {
  const {
    t, playing, loading, duration, togglePlay, next, prev, seek, volume, setVolume,
    shuffle, toggleShuffle, smartShuffle, toggleSmartShuffle, repeat, cycleRepeat, locale, palette, theme,
    queue, playOrder, playFromQueue, enqueue, moveInQueue, clearQueue, sortQueue,
  } = useStore()
  const [queueOpen, setQueueOpen] = useState(false)
  const upcoming = useMemo(() => {
    const order = playOrder.length > 0 ? playOrder : queue
    const index = order.findIndex((item) => item.id === track.id)
    if (index < 0) return order.filter((item) => item.id !== track.id)
    return repeat === 'all'
      ? [...order.slice(index + 1), ...order.slice(0, index)]
      : order.slice(index + 1)
  }, [queue, playOrder, repeat, track.id])
  // One lookup table keeps filtered rows from re-scanning the full queue per row.
  const queuePositions = useMemo(() => new Map(upcoming.map((item, index) => [item.id, index + 1])), [upcoming])
  const filter = useQueueFilter(upcoming)
  const reorder = useQueueReorder(filter.shown, track.id, repeat === 'all', moveInQueue, !filter.filtering)
  const sortBlocked = shuffle || smartShuffle || filter.filtering || upcoming.length < 2
  const sortHint = filter.filtering
    ? t('queue.sortFiltered')
    : shuffle || smartShuffle ? t('queue.sortShuffle') : t('queue.sortHint')
  const art = useMemo(() => artworkFor(track), [track.seed, track.artworkUrl])
  // Without a lyric line the side panel would be a tall empty column, so the artwork is allowed
  // to take the whole width instead of leaving half the window blank.
  const hasText = lines.length > 0 || status === 'loading'
  // The portal lives outside .app, so it cannot inherit the cover palette. Pass the few colour
  // variables it needs explicitly; otherwise every track would use the default green accent.
  const overlayStyle = {
    ...(palette ? paletteVars(palette) : {}),
    ...(theme.accent ? { '--accent': theme.accent, '--glow': theme.accent } : {}),
  } as CSSProperties
  const backdropStyle = { backgroundImage: `url("${art.url}")` } as CSSProperties

  // Mark the document while the cinema view is open: the live backdrop and weather can then stop
  // painting underneath an opaque overlay instead of spending a compositor frame on invisible pixels.
  useEffect(() => {
    document.body.classList.add('lyrics-full-open')
    return () => document.body.classList.remove('lyrics-full-open')
  }, [])

  // Escape belongs to the queue while it is open; only the next Escape leaves the cinema.
  useEffect(() => {
    if (!queueOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setQueueOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [queueOpen])

  const total = duration > 0 ? duration : track.duration

  return createPortal(
    <div className={`lyrics-full${hasText ? '' : ' lyrics-full--solo'}`} role="dialog" aria-modal="true" aria-label={`${track.title} — ${track.artist}`} style={overlayStyle}>
      <div className="lyrics-full__backdrop" style={backdropStyle} aria-hidden="true" />
      <div className="lyrics-full__veil" aria-hidden="true" />
      <button className="lyrics-full__close" onClick={onClose} aria-label={closeLabel} title={closeLabel}>
        <span>{closeLabel}</span>
        <IconClose size={18} />
      </button>
      <div className="lyrics-full__art">
        <div className="lyrics-full__coverwrap">
          <Cover fluid track={track} radius={20} className="lyrics-full__cover" playing={playing} onPlay={togglePlay} />
        </div>
        <div className="lyrics-full__meta">
          <span className="lyrics-full__eyebrow">{SOURCE_META[track.source]?.label ?? ''}</span>
          <h2 className="lyrics-full__title">{track.title}</h2>
          <span className="lyrics-full__artist">{track.artist}<FeaturedCredit track={track} className="lyrics-full__feat" /></span>

          <FullProgress track={track} total={total} playing={playing} onSeek={onSeek} />

          <div className="lyrics-full__controls">
            <button className={`iconbtn${shuffle ? ' is-on' : ''}`} onClick={toggleShuffle} aria-label={t('player.shuffle')} aria-pressed={shuffle}>
              <IconShuffle size={20} />
            </button>
            <button className={`iconbtn${smartShuffle ? ' is-on' : ''}`} onClick={toggleSmartShuffle} aria-label={t('player.smartShuffle')} aria-pressed={smartShuffle} title={t('player.smartShuffleHint')}>
              <IconSpark size={20} />
            </button>
            <button className="iconbtn" onClick={prev} aria-label={t('player.prev')}><IconPrev size={22} /></button>
            <button className="playbtn" onClick={togglePlay} aria-label={playing ? t('player.pause') : t('player.play')}>
              {loading ? <span className="spinner" /> : playing ? <IconPause size={24} /> : <IconPlay size={24} />}
            </button>
            <button className="iconbtn" onClick={next} aria-label={t('player.next')}><IconNext size={22} /></button>
            <button className={`iconbtn${repeat !== 'off' ? ' is-on' : ''}`} onClick={cycleRepeat} aria-label={t('player.repeat')} data-mode={repeat}>
              <IconRepeat size={20} />
              {repeat === 'one' && <i className="iconbtn__dot" />}
            </button>
          </div>

          <div className="lyrics-full__foot">
            <div className="lyrics-full__volume">
              <IconVolume size={17} />
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(event) => setVolume(Number(event.target.value))}
                aria-label={t('player.volume')}
              />
            </div>
            <LikeButton trackId={track.id} track={track} size={20} />
            <button
              type="button"
              className={`iconbtn lyrics-full__tool${queueOpen ? ' is-on' : ''}`}
              onClick={() => setQueueOpen((open) => !open)}
              aria-label={t('player.queue')}
              aria-expanded={queueOpen}
              title={t('player.queue')}
            >
              <IconQueue size={18} />
              {upcoming.length > 0 && <span className="lyrics-full__badge">{upcoming.length > 99 ? '99+' : upcoming.length}</span>}
            </button>
            <button
              type="button"
              className="iconbtn lyrics-full__tool"
              onClick={() => { setQueueOpen(false); openDownload(track) }}
              aria-label={t('download.title')}
              title={t('download.title')}
            >
              <IconDownload size={18} />
            </button>
            {source && <span className="lyrics__source">{source}</span>}
            <span className="lyrics-full__played">
              {formatCount(track.monthlyListeners, locale)} {t('now.listenersWord')}
            </span>
          </div>
        </div>
      </div>
      {hasText && (
        <div className="lyrics-full__text">
          {lines.length === 0 ? (
            <p className="lyrics__empty">
              <IconSpark size={16} />
              {status === 'loading' ? t('now.lyricsLoading') : empty}
            </p>
          ) : (
            <LyricsLines lines={lines} activeIndex={activeIndex} onSeek={onSeek} className="lyrics lyrics--full" playing={playing} />
          )}
        </div>
      )}
      {queueOpen && (
        <>
          <div className="lyrics-full__queue-scrim" onClick={() => setQueueOpen(false)} aria-hidden="true" />
          <aside className="lyrics-full__queue" role="dialog" aria-modal="false" aria-label={t('player.queue')}>
            <header className="lyrics-full__queue-head">
              <div>
                <h2 className="lyrics-full__queue-title">{t('player.queue')}</h2>
                {upcoming.length > 0 && <span className="lyrics-full__queue-hint">{t('queue.hint')}</span>}
              </div>
              <button type="button" className="iconbtn" onClick={() => setQueueOpen(false)} aria-label={t('common.close')}>
                <IconClose size={18} />
              </button>
            </header>
            {upcoming.length > 0 && (
              <div className="queue-tools queue-tools--wide">
                <QueueSearch
                  wide
                  value={filter.query}
                  onChange={filter.setQuery}
                  shown={filter.shown.length}
                  total={upcoming.length}
                  label={t('queue.search')}
                  placeholder={t('queue.searchPlaceholder')}
                  clearLabel={t('queue.clearSearch')}
                />
                {upcoming.length > 1 && (
                  <QueueSort
                    wide
                    disabled={sortBlocked}
                    hint={sortHint}
                    label={t('queue.sort')}
                    options={{ title: t('queue.sortTitle'), artist: t('queue.sortArtist'), duration: t('queue.sortDuration') }}
                    onSort={sortQueue}
                  />
                )}
              </div>
            )}
            <div className="lyrics-full__queue-list" {...reorder.listProps}>
              {filter.shown.length === 0 ? (
                <p className="lyrics-full__queue-empty">{filter.filtering ? t('queue.noMatches') : t('queue.empty')}</p>
              ) : filter.shown.map((item, index) => (
                <div className={`lyrics-full__queue-row${reorder.rowClass(item.id)}`} key={item.id} {...reorder.rowProps(item, index)}>
                  <button
                    type="button"
                    className="lyrics-full__queue-drag"
                    {...reorder.handleProps(item, index)}
                    aria-label={filter.filtering ? t('queue.reorderFiltered') : t('queue.reorder')}
                    aria-keyshortcuts={filter.filtering ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
                    title={filter.filtering ? t('queue.reorderFiltered') : t('queue.reorder')}
                  >
                    <IconGrip size={13} />
                  </button>
                  <button
                    type="button"
                    className="lyrics-full__queue-play"
                    onClick={() => {
                      playFromQueue(item)
                      setQueueOpen(false)
                    }}
                  >
                    <span className="lyrics-full__queue-index">{String(queuePositions.get(item.id) ?? index + 1).padStart(2, '0')}</span>
                    <span className="lyrics-full__queue-copy">
                      <strong>{item.title}</strong>
                      <em>{item.artist}</em>
                    </span>
                    <span className="lyrics-full__queue-time">{formatTime(item.duration)}</span>
                  </button>
                  <button
                    type="button"
                    className="lyrics-full__queue-pin"
                    aria-label={t('queue.playNext')}
                    title={t('queue.playNext')}
                    disabled={upcoming[0]?.id === item.id}
                    onClick={() => enqueue([item], 'next')}
                  >
                    <IconNext size={13} />
                  </button>
                </div>
              ))}
            </div>
            {upcoming.length > 0 && (
              <footer className="lyrics-full__queue-foot">
                <button type="button" className="textbtn" onClick={() => { clearQueue(); setQueueOpen(false) }}>{t('queue.clear')}</button>
              </footer>
            )}
          </aside>
        </>
      )}
    </div>,
    document.body,
  )
}

export function NowPlaying() {
  const { current, playing, t, locale, setView, plays, seek, playTrack, openArtist, knownTracks, playbackRate } = useStore()
  const [remote, setRemote] = useState<{ id: string; lines: LyricLine[]; source: LyricsSource } | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'done'>('idle')
  // Only the synthetic Leafy Lab catalogue gets generated words. A real track shows its real
  // lyrics or nothing at all: invented lines next to a real song are just wrong text.
  const procedural = useMemo(() => (current && current.source === 'leefy' ? lyricsFor(current) : []), [current])
  const lyrics = remote && current && remote.id === current.id ? remote.lines : procedural

  useEffect(() => {
    const track = current
    if (!track || track.source === 'leefy') {
      setRemote(null)
      setStatus('idle')
      return
    }
    let alive = true
    setRemote(null)
    setStatus('loading')
    void fetchLyrics(track.artist, track.title, track.duration)
      .then((result) => {
        if (!alive || !result) return
        setRemote({ id: track.id, lines: result.lines, source: result.source })
      })
      .finally(() => { if (alive) setStatus('done') })
    return () => { alive = false }
  }, [current])
  const focused = useWindowFocus()
 const [full, setFull] = useState(false)
 // The panel is display:none below 1081px; full-screen lyrics still need the clock.
 const wide = useMediaQuery('(min-width: 1081px)')
  // An unfocused window is behind another app, and a narrow window hides the panel; stop even
 // the lyric clock until it is looked at again, then the next tick catches the highlight up.
  const ticking = focused && (wide || full)
 // YouTube plays in another window: engine.position() stands still there, so the panel must
// read that window's clock or every line stays unhighlighted for the whole song.
 const readClock = current?.source === 'youtube' ? ytPosition : () => engine.position()
 const activeIndex = useActiveLine(lyrics, playing && ticking, ticking, readClock, playbackRate)
  const seekRef = useRef(seek)
  seekRef.current = seek
  const handleSeek = useCallback((time: number) => seekRef.current(time), [])

  useEffect(() => {
    if (!full) return
    // The in-app overlay is not the same thing as a borderless window: entering native full
    // screen removes the Windows title bar, and the close button is the visible way back.
    void window.leafy?.fullscreen?.(true)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Sheets live above the cinema; their own Escape handler closes them first.
      if (document.querySelector('.lyrics-full__queue, .sheet--download')) return
      setFull(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      void window.leafy?.fullscreen?.(false)
    }
  }, [full])

  // F is the one-key way into the cinema view, even when the pointer is far from the expand
  // button. Escape closes it through the listener above.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'KeyF' || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return
      event.preventDefault()
      setFull((value) => !value)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!current) {
    return (
      <aside className="now now--empty">
        <div className="now__head">
          <span className="now__eyebrow">{t('now.playing')}</span>
        </div>
        <div className="now__ghost">
          <svg viewBox="0 0 120 120" width="64" height="64" aria-hidden="true">
            <circle cx="60" cy="60" r="44" fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.2" />
            <circle cx="60" cy="60" r="30" fill="none" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1.2" />
            <path d="M60 78c0-12 7-19 17-21-1 11-7 18-17 21Z" fill="currentColor" opacity="0.35" />
          </svg>
        </div>
        <h2 className="now__empty-title">{t('now.empty')}</h2>
        <p className="now__hint">{t('now.emptyHint')}</p>
        <div className="now__queue">
          {knownTracks.slice(0, 4).map((track) => (
            <button key={track.id} className="now__qitem" onClick={() => playTrack(track, knownTracks)}>
              <Cover track={track} size={38} radius={7} />
              <span className="now__qtext">
                <strong>{track.title}</strong>
                <em>{track.artist}<FeaturedCredit track={track} className="queuepanel__feat" /></em>
              </span>
            </button>
          ))}
        </div>
        <p className="now__tips">{t('now.tips')}</p>
      </aside>
    )
  }

  const genre = GENRE_LABELS[current.genre as GenreKey]?.[locale] ?? current.genre
  const source = SOURCE_META[current.source]
  const yourPlays = plays[current.id] ?? 0

  return (
    <aside className="now">
      <div className="now__head">
        <span className="now__eyebrow">{t('now.playing')}</span>
        <div className="now__headbtns">
          <button className="iconbtn iconbtn--ghost" onClick={() => setFull(true)} aria-label={t('now.expand')} title={t('now.expand')}>
            <IconExpand size={16} />
          </button>
          <button className="iconbtn iconbtn--ghost" onClick={() => setView('equalizer')} aria-label={t('nav.equalizer')}>
            <IconSliders size={17} />
          </button>
        </div>
      </div>

      <div className="now__artwrap">
        <Visualizer variant="ring" height={280} idle={!playing || !focused || full} />
        <Cover key={current.id} track={current} size={168} radius={15} className="now__art" />
      </div>

      <div className="now__info">
        <h2 className="now__title" key={`t-${current.id}`}>{current.title}</h2>
 <div className="now__credit">
 <button className="now__artist now__artist--link" onClick={() => openArtist(primaryArtist(current))} title={t('artist.open')}>
 {current.artist}
 </button>
 <FeaturedCredit track={current} className="now__feat" />
 </div>
 <div className="now__chips">
          <span className="tag">{genre}</span>
          <span className="tag tag--source" style={{ ['--tag-color' as string]: source.color }}>{source.label}</span>
          <span className="tag tag--quiet">{current.year}</span>
          <span className="tag tag--quiet">{current.bpm} BPM</span>
        </div>
        <div className="now__actions">
          <LikeButton trackId={current.id} track={current} size={19} />
          <button className="iconbtn now__download" title={t('download.title')} aria-label={t('download.title')} onClick={() => openDownload(current)}>
            <IconDownload size={18} />
          </button>
          {current.externalUrl && (
            <a className="now__link" href={current.externalUrl} target="_blank" rel="noreferrer">
              {t('common.source')}
            </a>
          )}
        </div>
      </div>

      {lyrics.length === 0 ? (
        <div className="lyrics">
          <p className="lyrics__empty">
            <IconSpark size={16} />
            {status === 'loading' && current.source !== 'leefy'
              ? t('now.lyricsLoading')
              : current.source === 'leefy'
                ? t('now.instrumental')
                : t('now.noLyrics')}
          </p>
        </div>
      ) : (
        <LyricsLines lines={lyrics} activeIndex={activeIndex} onSeek={handleSeek} playing={playing} />
      )}

      {lyrics.length > 0 && remote && current && remote.id === current.id && (
        <span className="lyrics__source">
          {({ lrclib: 'LRCLIB', genius: 'Genius', lyricsovh: 'lyrics.ovh', lyrist: 'Lyrist', textyl: 'Textyl' } as Record<string, string>)[remote.source] ?? remote.source}
        </span>
      )}
      {lyrics.length === 0 && status === 'done' && current.source !== 'leefy' && (
        <a className="lyrics__search" href={geniusSearchUrl(current.artist, current.title)} target="_blank" rel="noreferrer">
          {t('now.searchLyrics')}
        </a>
      )}

      <div className="now__foot">
        <div>
          <span className="now__num">{formatCount(current.monthlyListeners, locale)}</span>
          <span className="now__label">{t('common.listeners')} / {t('stats.monthly').toLowerCase()}</span>
        </div>
        <div>
          <span className="now__num">{yourPlays}</span>
          <span className="now__label">{t('stats.yourPlays')}</span>
        </div>
      </div>
      {full && (
        <LyricsFull
          track={current}
          lines={lyrics}
          activeIndex={activeIndex}
          source={remote && remote.id === current.id
            ? ({ lrclib: 'LRCLIB', genius: 'Genius', lyricsovh: 'lyrics.ovh', lyrist: 'Lyrist', textyl: 'Textyl' } as Record<string, string>)[remote.source] ?? remote.source
            : null}
          status={status}
          empty={current.source === 'leefy' ? t('now.instrumental') : t('now.noLyrics')}
          onSeek={handleSeek}
          onClose={() => setFull(false)}
          closeLabel={t('now.exitFullscreen')}
        />
      )}
    </aside>
  )
}

