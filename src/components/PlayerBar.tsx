import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { engine } from '../audio/engine'
import { ytPosition } from '../lib/ytClock'
import { formatSpan, formatTime } from '../lib/format'
import { trackCount } from '../i18n'
import { Cover } from './Cover'
import { useWindowFocus } from '../lib/useFocus'
import { LikeButton } from './LikeButton'
import { FeaturedCredit } from './FeaturedCredit'
import { primaryArtist } from '../lib/credits'
import {
  IconNext, IconPause, IconPlay, IconPrev, IconRepeat, IconShuffle, IconSpark, IconVolume, IconSliders,
 IconMoon, IconKeyboard, IconClose, IconQueue, IconCheck, IconPlaylist, IconGrip,
} from './Icons'
import { useQueueReorder } from '../lib/useQueueReorder'
import { useQueueFilter } from '../lib/useQueueFilter'
import { QueueSearch } from './QueueSearch'
import { QueueSort } from './QueueSort'

const SLEEP_CHOICES = [15, 30, 45, 60]
const RATE_CHOICES = [0.75, 1, 1.25, 1.5, 2]

function rateText(value: number, locale: string): string {
 return `${value.toLocaleString(locale === 'ru' ? 'ru-RU' : 'en-US', { maximumFractionDigits: 2 })}×`
}

/**
 * A one-line frame-rate readout. It samples in a short burst on arrival and while the pointer
 * hovers over it, writing into the DOM instead of setting state; an always-on rAF kept the
 * compositor busy at the display refresh rate even in pause.
 */
 function FpsMeter({ hint }: { hint: string }) {
 const badgeRef = useRef<HTMLSpanElement | null>(null)
 const valueRef = useRef<HTMLSpanElement | null>(null)
 const focused = useWindowFocus()
 useEffect(() => {
 const badge = badgeRef.current
 if (!badge || !focused) return
 let frames = 0
 let last = performance.now()
 // The first frames after a view mounts include layout, audio setup and image decode. Counting
 // them made the badge flash 5 fps on a machine that renders at 180; skip the warm-up window.
 let warmUntil = last + 500
 let raf = 0
 let alive = true
 let sampling = false
 let hovered = false
 const tick = (now: number) => {
 if (now < warmUntil) {
 last = now
 if (alive && sampling) raf = requestAnimationFrame(tick)
 return
 }
 frames += 1
 const span = now - last
 if (span >= 500) {
 if (valueRef.current) valueRef.current.textContent = String(Math.round((frames * 1000) / span))
 frames = 0
 last = now
 }
 if (alive && sampling) raf = requestAnimationFrame(tick)
 }
 const start = (fresh = false) => {
 if (sampling) return
 sampling = true
 frames = 0
 last = performance.now()
 if (fresh) warmUntil = last + 500
 raf = requestAnimationFrame(tick)
 }
 const stop = () => {
 sampling = false
 if (raf) cancelAnimationFrame(raf)
 raf = 0
 }
 // One short sample on arrival gives the badge a real number; after that it measures
 // only while the pointer is over it. A permanent rAF keeps the compositor awake at
 // the display refresh rate and used to cost several percent of a core even in pause.
 const initial = window.setTimeout(() => { if (!hovered) stop() }, 2200)
 start(true)
 const onEnter = () => { hovered = true; start() }
 const onLeave = () => { hovered = false; stop() }
 badge.addEventListener('pointerenter', onEnter)
 badge.addEventListener('pointerleave', onLeave)
 return () => {
 alive = false
 window.clearTimeout(initial)
 stop()
 badge.removeEventListener('pointerenter', onEnter)
 badge.removeEventListener('pointerleave', onLeave)
 }
 }, [focused])
 return (
 <span ref={badgeRef} className="fps" title={hint}>
 <span ref={valueRef}>—</span> fps
 </span>
 )
}

type SeekBarProps = {
  playing: boolean
  total: number
  onSeek: (time: number) => void
  label: string
  /** Engine position, or the YouTube window's clock when that window is the one playing. */
  readPosition: () => number
}

// Progress is written straight into the DOM: the player bar used to re-render 14 times a second
// with a width transition on top, which kept the whole footer in layout while music played.
function SeekBar({ playing, total, onSeek, label, readPosition }: SeekBarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const readRef = useRef(readPosition)
  readRef.current = readPosition
  const bufferRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const nowRef = useRef<HTMLSpanElement | null>(null)
  const totalRef = useRef(total)
  const seekRef = useRef(onSeek)
  const widthRef = useRef(0)
  const draggingRef = useRef(false)
 // While the pointer is down the thumb follows the cursor locally; the expensive seek is
 // committed once, on release. Restarting a synth buffer on every pixel made dragging stutter.
 const dragValueRef = useRef<number | null>(null)
  const paintRef = useRef<() => void>(() => {})
  const flashRef = useRef(0)
  // A seek the listener asked for glides, the clock tick does not: see the stylesheet note. The
  // class is a one-shot, so the compositor never animates the bar while the timer just ticks.
  const flashSeek = () => {
    const track = trackRef.current
    if (!track) return
    track.classList.add('is-seeking')
    window.clearTimeout(flashRef.current)
    flashRef.current = window.setTimeout(() => track.classList.remove('is-seeking'), 340)
  }
  const labelRef = useRef('')
  const focused = useWindowFocus()
  totalRef.current = total
  seekRef.current = onSeek

  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const observer = new ResizeObserver((entries) => {
      widthRef.current = entries[0]?.contentRect.width ?? 0
    })
    observer.observe(track)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const paint = () => {
      const span = totalRef.current
      const position = Math.max(0, Math.min(dragValueRef.current ?? readRef.current(), span || 0))
      const ratio = span > 0 ? position / span : 0
      if (bufferRef.current) bufferRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`
      if (thumbRef.current) thumbRef.current.style.transform = `translate3d(${(ratio * widthRef.current).toFixed(1)}px, -50%, 0)`
      // The clock only changes once a second, and each text write costs a style pass over the
      // footer, so the label and the ARIA values are written only when the second really ticks.
      const label = formatTime(position)
      if (nowRef.current && label !== labelRef.current) {
        nowRef.current.textContent = label
        labelRef.current = label
        if (trackRef.current) {
          trackRef.current.setAttribute('aria-valuenow', String(Math.round(position)))
          trackRef.current.setAttribute('aria-valuetext', `${label} / ${formatTime(span)}`)
        }
      }
    }
    paintRef.current = paint
    paint()
    if (!playing) return
    // A timer, not requestAnimationFrame: the bar only needs four updates a second, and a pending
    // rAF keeps Chromium building a full frame sixty times a second for a moving slider. Behind
    // another window nobody watches the thumb move, so the clock stops and repaints on focus.
    if (!focused) return
    // The footer is invisible behind the cinema overlay. Do not write its slider and labels
    // four times a second while nobody can see them; the first tick after closing repaints.
    const tick = () => {
      if (document.body.classList.contains('lyrics-full-open')) return
      paint()
    }
    const timer = window.setInterval(tick, 320)
    return () => window.clearInterval(timer)
  }, [playing, total, focused])

 const seekAt = (clientX: number) => {
 const rect = trackRef.current?.getBoundingClientRect()
 if (!rect || rect.width === 0) return
 const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
 dragValueRef.current = ratio * (totalRef.current || 0)
 paintRef.current()
 }

 const endDrag = () => {
 if (!draggingRef.current) return
 draggingRef.current = false
 const target = dragValueRef.current
 dragValueRef.current = null
 if (target === null) return
 flashSeek()
 seekRef.current(target)
 // One delayed repaint keeps the thumb where it landed while the buffer restarts.
 window.setTimeout(() => paintRef.current(), 60)
 }

  return (
    <div className="seekbar">
      <span className="seekbar__time" ref={nowRef}>{formatTime(0)}</span>
      <div
        className="seekbar__track"
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={0}
        onPointerDown={(event) => {
          draggingRef.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          seekAt(event.clientX)
        }}
        onPointerMove={(event) => {
          if (draggingRef.current) seekAt(event.clientX)
        }}
 onPointerUp={(event) => {
 if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
 endDrag()
 }}
 onPointerCancel={endDrag}
        onKeyDown={(event) => {
          const span = totalRef.current || 0
          const step = event.shiftKey ? 30 : 5
 let target: number | null = null
 if (event.key === 'ArrowLeft') target = Math.max(0, readRef.current() - step)
 else if (event.key === 'ArrowRight') target = Math.min(span, readRef.current() + step)
 else if (event.key === 'Home') target = 0
 else if (event.key === 'End') target = span
 if (target === null) return
 event.preventDefault()
 flashSeek()
 seekRef.current(target)
 // The paint timer runs four times a second; seek once now so the thumb answers the key at once.
 window.setTimeout(() => paintRef.current(), 60)
        }}
      >
        <div className="seekbar__buffer" ref={bufferRef}>
          <div className="seekbar__fill" />
        </div>
        <span className="seekbar__thumb" ref={thumbRef} />
      </div>
      <span className="seekbar__time">{formatTime(total)}</span>
    </div>
  )
}

export function PlayerBar() {
 const {
 current, currentId, playing, loading, playError, duration, volume, playbackRate, shuffle, smartShuffle, repeat, locale,
 togglePlay, next, prev, seek, setVolume, setPlaybackRate, toggleShuffle, toggleSmartShuffle, cycleRepeat,
 setView, t, eq, sleep, setSleep, setHelpOpen, openArtist, youtubeVideo, removeFromQueue, clearQueue,
 queue, playOrder, playFromQueue, playQueue, enqueue, moveInQueue, sortQueue, createPlaylist, addTracksToPlaylist, openPlaylist,
 } = useStore()
 const [sleepOpen, setSleepOpen] = useState(false)
 const [queueOpen, setQueueOpen] = useState(false)
 const [rateOpen, setRateOpen] = useState(false)
 const [queueSaveOpen, setQueueSaveOpen] = useState(false)
 const [queueName, setQueueName] = useState('')
 const [queueSaved, setQueueSaved] = useState<{ id: string; name: string } | null>(null)
 const total = duration || current?.duration || 0
 // The panel lists the queue in the order it will actually be heard; with shuffle on, the walk
 // order is what plays, so a plain queue would show songs that are not next.
 const order = useMemo(() => (playOrder.length > 0 ? playOrder : queue), [playOrder, queue])
 const currentIndex = useMemo(() => (currentId ? order.findIndex((item) => item.id === currentId) : -1), [order, currentId])
 const upcoming = useMemo(() => (currentIndex >= 0
 ? repeat === 'all'
 ? [...order.slice(currentIndex + 1), ...order.slice(0, currentIndex)]
 : order.slice(currentIndex + 1)
 : queue.filter((item) => item.id !== currentId)), [order, currentIndex, repeat, queue, currentId])
 const queuedSeconds = useMemo(() => upcoming.reduce((sum, track) => sum + Math.max(0, track.duration || 0), 0), [upcoming])
// One lookup table keeps filtered rows from re-scanning the full queue per row.
const queuePositions = useMemo(() => new Map(upcoming.map((track, index) => [track.id, index + 1])), [upcoming])
const filter = useQueueFilter(upcoming)
// Reordering while filtered would skip hidden rows; the grip waits for the clear button.
const reorder = useQueueReorder(filter.shown, currentId, repeat === 'all', moveInQueue, !filter.filtering)
const sortBlocked = shuffle || smartShuffle || filter.filtering || upcoming.length < 2
const sortHint = filter.filtering
 ? t('queue.sortFiltered')
 : shuffle || smartShuffle ? t('queue.sortShuffle') : t('queue.sortHint')

// A closed panel should not remember yesterday's filter.
useEffect(() => {
 if (!queueOpen) filter.setQuery('')
}, [queueOpen, filter.setQuery])

 useEffect(() => {
 if (!queueOpen && !sleepOpen && !rateOpen) return
 const onKey = (event: KeyboardEvent) => {
 if (event.key === 'Escape') {
 setQueueOpen(false)
 setSleepOpen(false)
 setRateOpen(false)
 event.stopPropagation()
 }
 }
 window.addEventListener('keydown', onKey)
 return () => window.removeEventListener('keydown', onKey)
 }, [queueOpen, sleepOpen, rateOpen])
 

 // Closing the panel is also the end of a half-typed playlist name and of the saved receipt.
 useEffect(() => {
 if (queueOpen) return
 setQueueSaveOpen(false)
 setQueueName('')
 setQueueSaved(null)
 }, [queueOpen])

 // The panel is an ad-hoc order; this turns the whole visible run, including the current
 // track, into a real playlist without asking the listener to rebuild it by hand.
 const saveQueueAsPlaylist = () => {
 const name = queueName.trim()
 if (!name) return
 const seen = new Set<string>()
 const tracks = (current ? [current, ...upcoming] : upcoming).filter((track) => {
 if (seen.has(track.id)) return false
 seen.add(track.id)
 return true
 })
 if (tracks.length === 0) return
 const id = createPlaylist(name)
 addTracksToPlaylist(id, tracks)
 setQueueSaved({ id, name })
 setQueueSaveOpen(false)
 setQueueName('')
 }

  return (
    <footer className="player">
      <div className="player__now">
        {current ? (
          <>
            <Cover track={current} size={54} radius={10} />
            <div className="player__text">
              <span className="player__title">{current.title}</span>
              {loading ? (
                <span className="player__artist">{t('player.preparing')}</span>
              ) : playError && playError === currentId ? (
                <span className="player__artist player__artist--warn">{t('player.noStream')}</span>
              ) : (
                <div className="player__meta">
                  <button
                    className="player__artist player__artist--link"
                    onClick={() => openArtist(primaryArtist(current))}
                    title={t('artist.open')}
                  >
                    {current.artist}
                  </button>
 <FeaturedCredit track={current} className="player__feat" />
                  {youtubeVideo ? <span className="player__origin">YouTube Music</span> : null}
                </div>
              )}
            </div>
            <LikeButton trackId={current.id} track={current} size={17} />
          </>
        ) : (
          <div className="player__text player__text--idle">
            <span className="player__title">{t('now.playing')}</span>
            <span className="player__artist">{t('app.tagline')}</span>
          </div>
        )}
      </div>

      <div className="player__center">
        <div className="transport">
          <button className={`iconbtn${shuffle ? ' is-on' : ''}`} onClick={toggleShuffle} aria-label={t('player.shuffle')} aria-pressed={shuffle}>
            <IconShuffle size={17} />
          </button>
          <button className={`iconbtn${smartShuffle ? ' is-on' : ''}`} onClick={toggleSmartShuffle} aria-label={t('player.smartShuffle')} aria-pressed={smartShuffle} title={t('player.smartShuffleHint')}>
            <IconSpark size={17} />
          </button>
          <button className="iconbtn" onClick={prev} aria-label={t('player.prev')}><IconPrev size={18} /></button>
          <button className="playbtn" onClick={togglePlay} aria-label={playing ? t('player.pause') : t('player.play')}>
            {loading ? <span className="spinner" /> : playing ? <IconPause size={20} /> : <IconPlay size={20} />}
          </button>
          <button className="iconbtn" onClick={next} aria-label={t('player.next')}><IconNext size={18} /></button>
          <button className={`iconbtn${repeat !== 'off' ? ' is-on' : ''}`} onClick={cycleRepeat} aria-label={t('player.repeat')} data-mode={repeat}>
            <IconRepeat size={17} />
            {repeat === 'one' && <i className="iconbtn__dot" />}
          </button>
        </div>

        <SeekBar
          playing={playing}
          total={total}
          onSeek={seek}
          label={t('common.track')}
          readPosition={youtubeVideo ? () => ytPosition() : () => engine.position()}
        />
      </div>

      <div className="player__right">
 <div className="queuebar">
 <button
 className={`iconbtn${queueOpen ? ' is-on' : ''}`}
 onClick={() => { setSleepOpen(false); setRateOpen(false); setQueueOpen((open) => !open) }}
 aria-haspopup="dialog"
 aria-expanded={queueOpen}
 aria-label={t('player.queue')}
 title={t('player.queue')}
 >
 <IconQueue size={18} />
 {upcoming.length > 0 ? <span className="queuebar__count">{upcoming.length}</span> : null}
 </button>
 {queueOpen ? (
 <>
 <div className="queuepanel__scrim" onClick={() => setQueueOpen(false)} />
 <section className="queuepanel" role="dialog" aria-label={t('player.queue')}>
 <header className="queuepanel__head">
 <div>
 <h2 className="queuepanel__title">{t('player.queue')}</h2>
 <span className="queuepanel__hint">{upcoming.length > 0 ? t('queue.hint') : t('queue.empty')}</span>
{upcoming.length > 0 ? (
<span className="queuepanel__total">
{upcoming.length} {trackCount(t, locale, upcoming.length)} · {formatSpan(queuedSeconds, locale)}
</span>
) : null}
 </div>
 <div className="queuepanel__actions">
 <button className="iconbtn" onClick={() => setQueueOpen(false)} aria-label={t('common.close')}>
 <IconClose size={17} />
 </button>
 {upcoming.length > 0 ? (
 <>
 <button className="queuepanel__playall" onClick={playQueue}>{t('queue.playAll')}</button>
 <button className="queuepanel__clear" onClick={clearQueue}>{t('queue.clear')}</button>
 </>
 ) : null}
 </div>
 </header>
 {upcoming.length > 0 ? (
 <div className="queue-tools">
 <QueueSearch
 value={filter.query}
 onChange={filter.setQuery}
 shown={filter.shown.length}
 total={upcoming.length}
 label={t('queue.search')}
 placeholder={t('queue.searchPlaceholder')}
 clearLabel={t('queue.clearSearch')}
 />
 {upcoming.length > 1 ? (
 <QueueSort
 disabled={sortBlocked}
 hint={sortHint}
 label={t('queue.sort')}
 options={{ title: t('queue.sortTitle'), artist: t('queue.sortArtist'), duration: t('queue.sortDuration') }}
 onSort={sortQueue}
 />
 ) : null}
 </div>
 ) : null}
 {current ? (
 <div className="queuepanel__now">
 <Cover track={current} size={40} radius={8} />
 <div className="queuepanel__text">
 <span className="queuepanel__label">{t('queue.now')}</span>
 <strong>{current.title}</strong>
 <em>{current.artist}<FeaturedCredit track={current} className="queuepanel__feat" /></em>
 </div>
 {playing ? <span className="queuepanel__pulse" aria-hidden="true" /> : null}
 </div>
 ) : null}
 <div className="queuepanel__list" {...reorder.listProps}>
 {filter.shown.map((track, index) => (
 <div className={`queuepanel__row${reorder.rowClass(track.id)}`} key={track.id} {...reorder.rowProps(track, index)}>
 <button
 type="button"
 className="queuepanel__drag"
 {...reorder.handleProps(track, index)}
 aria-label={filter.filtering ? t('queue.reorderFiltered') : t('queue.reorder')}
 aria-keyshortcuts={filter.filtering ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
 title={filter.filtering ? t('queue.reorderFiltered') : t('queue.reorder')}
 >
 <IconGrip size={13} />
 </button>
 <button
 className="queuepanel__play"
 onClick={() => {
 playFromQueue(track)
 setQueueOpen(false)
 }}
 title={track.title}
 >
 <span className="queuepanel__index">{queuePositions.get(track.id) ?? index + 1}</span>
 <Cover track={track} size={38} radius={7} />
 <span className="queuepanel__text">
 <strong>{track.title}</strong>
 <em>{track.artist}<FeaturedCredit track={track} className="queuepanel__feat" /></em>
 </span>
 <span className="queuepanel__time">{formatTime(track.duration)}</span>
 </button>
 <button
 className="queuepanel__next"
 aria-label={t('queue.playNext')}
 title={t('queue.playNext')}
 disabled={upcoming[0]?.id === track.id}
 onClick={() => enqueue([track], 'next')}
 >
 <IconNext size={13} />
 </button>
 <button
 className="queuepanel__remove"
 aria-label={t('queue.remove')}
 title={t('queue.remove')}
 onClick={() => removeFromQueue(track.id)}
 >
 <IconClose size={13} />
 </button>
 </div>
 ))}
 {filter.shown.length === 0 ? (
 <p className="queuepanel__empty">{filter.filtering ? t('queue.noMatches') : t('queue.empty')}</p>
 ) : null}
 </div>
 {(current || upcoming.length > 0) ? (
 <div className="queuepanel__foot">
 {queueSaved ? (
 <div className="queuepanel__saved">
 <span><IconCheck size={13} />{t('queue.saved', { name: queueSaved.name })}</span>
 <button className="queuepanel__open" onClick={() => { openPlaylist(queueSaved.id); setQueueOpen(false) }}>
 {t('queue.open')}
 </button>
 </div>
 ) : queueSaveOpen ? (
 <form
 className="queuepanel__saveform"
 onSubmit={(event) => { event.preventDefault(); saveQueueAsPlaylist() }}
 >
 <input
 autoFocus
 value={queueName}
 onChange={(event) => setQueueName(event.target.value)}
 onKeyDown={(event) => {
 if (event.key !== 'Escape') return
 event.stopPropagation()
 setQueueSaveOpen(false)
 setQueueName('')
 }}
 placeholder={t('menu.newPlaylist')}
 aria-label={t('menu.newPlaylist')}
 maxLength={48}
 />
 <button
 className="queuepanel__savego"
 type="submit"
 disabled={!queueName.trim()}
 aria-label={t('playlists.create')}
 title={t('playlists.create')}
 >
 <IconCheck size={14} />
 </button>
 <button
 className="queuepanel__savecancel"
 type="button"
 onClick={() => { setQueueSaveOpen(false); setQueueName('') }}
 aria-label={t('common.close')}
 title={t('common.close')}
 >
 <IconClose size={13} />
 </button>
 </form>
 ) : (
 <button
 className="queuepanel__savetoggle"
 onClick={() => { setQueueSaveOpen(true); setQueueSaved(null) }}
 >
 <IconPlaylist size={14} />
 <span>{t('queue.save')}</span>
 </button>
 )}
 </div>
 ) : null}
 </section>
 </>
 ) : null}
 </div>
        <div className="sleepbar">
          <button
            className={`iconbtn${sleep.mode ? ' is-on' : ''}`}
            onClick={() => { setQueueOpen(false); setRateOpen(false); setSleepOpen((open) => !open) }}
            aria-haspopup="menu"
            aria-expanded={sleepOpen}
            aria-label={t('sleep.title')}
title={sleep.mode === 'timer' && sleep.minutes ? t('sleep.left', { n: sleep.minutes }) : sleep.mode === 'track' ? t('sleep.track') : sleep.mode === 'album' ? t('sleep.album') : t('sleep.title')}
          >
            <IconMoon size={17} />
            {sleep.mode ? <i className="iconbtn__dot" /> : null}
          </button>
          {sleepOpen ? (
            <>
              <div className="sleepbar__scrim" onClick={() => setSleepOpen(false)} />
              <div className="sleepbar__menu" role="menu" aria-label={t('sleep.title')}>
                <span className="sleepbar__title">{t('sleep.title')}</span>
                <button
                  role="menuitemradio"
                  aria-checked={sleep.mode === 'track'}
                  className={sleep.mode === 'track' ? 'is-active' : ''}
                  onClick={() => {
                    setSleep(1, 'track')
                    setSleepOpen(false)
                  }}
                >
                  {t('sleep.track')}
                </button>
                <button
                  role="menuitemradio"
                  aria-checked={sleep.mode === 'album'}
                  className={sleep.mode === 'album' ? 'is-active' : ''}
                  onClick={() => {
                    setSleep(1, 'album')
                    setSleepOpen(false)
                  }}
                >
                  {t('sleep.album')}
                </button>
                <div className="sleepbar__line" />

                {SLEEP_CHOICES.map((minutes) => (
                  <button
                    key={minutes}
                    role="menuitemradio"
                    aria-checked={sleep.mode === 'timer' && sleep.minutes === minutes}
                    className={sleep.mode === 'timer' && sleep.minutes === minutes ? 'is-active' : ''}
                    onClick={() => {
                      setSleep(minutes)
                      setSleepOpen(false)
                    }}
                  >
                    {minutes} {t('common.min')}
                  </button>
                ))}
                <button
                  role="menuitem"
                  className="sleepbar__off"
                  disabled={!sleep.mode}
                  onClick={() => {
                    setSleep(null)
                    setSleepOpen(false)
                  }}
                >
                  {t('sleep.off')}
                </button>
              </div>
            </>
          ) : null}
        </div>
        <div className="sleepbar">
 <button
 className={`iconbtn ratebtn${playbackRate !== 1 ? ' is-on' : ''}`}
 onClick={() => { setQueueOpen(false); setSleepOpen(false); setRateOpen((open) => !open) }}
 aria-haspopup="menu"
 aria-expanded={rateOpen}
 aria-label={t('player.speed')}
 title={`${t('player.speed')} · ${rateText(playbackRate, locale)}`}
 >
 <span>{rateText(playbackRate, locale)}</span>
 </button>
 {rateOpen ? (
 <>
 <div className="sleepbar__scrim" onClick={() => setRateOpen(false)} />
 <div className="sleepbar__menu" role="menu" aria-label={t('player.speed')}>
 <span className="sleepbar__title">{t('player.speed')}</span>
 {RATE_CHOICES.map((value) => (
 <button
 key={value}
 role="menuitemradio"
 aria-checked={playbackRate === value}
 className={playbackRate === value ? 'is-active' : ''}
 onClick={() => { setPlaybackRate(value); setRateOpen(false) }}
 >
 {rateText(value, locale)}
 </button>
 ))}
 </div>
 </>
 ) : null}
 </div>
 <button className="iconbtn" onClick={() => setHelpOpen(true)} aria-label={t('keys.title')} title={t('keys.title')}>
          <IconKeyboard size={17} />
        </button>
        <button className="iconbtn" onClick={() => setView('equalizer')} aria-label={t('nav.equalizer')} title={t('nav.equalizer')}>
          <IconSliders size={18} />
          {eq.some((value) => Math.abs(value) > 0.4) && <i className="iconbtn__dot" />}
        </button>
        <div className="volume-control">
          <IconVolume size={17} />
          <input
            className="volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            style={{ ['--vol' as string]: `${Math.round(volume * 100)}%` }}
            onChange={(event) => setVolume(Number(event.target.value))}
            onWheel={(event) => {
              event.preventDefault()
              const next = Math.round((volume + (event.deltaY < 0 ? 0.02 : -0.02)) * 100) / 100
              setVolume(Math.min(1, Math.max(0, next)))
            }}
            aria-label={t('player.volume')}
            aria-valuetext={`${Math.round(volume * 100)}%`}
            title={`${Math.round(volume * 100)}%`}
          />
          <span className="volume__value" aria-hidden="true">{Math.round(volume * 100)}</span>
        </div>
        <FpsMeter hint={t('player.fpsHint')} />
      </div>
    </footer>
  )
}