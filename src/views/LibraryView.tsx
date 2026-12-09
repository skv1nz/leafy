import { useDeferredValue, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { TrackRow } from '../components/TrackRow'
import { Cover } from '../components/Cover'
import { IconClock, IconClose, IconHeart, IconPlay, IconShuffle } from '../components/Icons'
import { LikeButton } from '../components/LikeButton'
import { ArtScaleControl } from '../components/ArtScaleControl'
import { FeaturedCredit } from '../components/FeaturedCredit'
import { trackCount } from '../i18n'
import { featuredArtists } from '../lib/credits'
import { usePrewarm } from '../lib/usePrewarm'

type LibraryTab = 'liked' | 'history'

/** Shuffling a list should not always start with the same song: pick a random entry as its start. */
function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)] ?? items[0]
}

export function LibraryView() {
 const { t, locale, liked, plays, history: recentHistory, clearHistory, playTrack, setView, trackById, knownTracks, prewarm } = useStore()
 const [tab, setTab] = useState<LibraryTab>(liked.length > 0 ? 'liked' : 'history')
 // Typing stays ahead of the grid: the deferred value lets a keystroke paint before the list
 // is rebuilt, so a few hundred liked tracks never make the search box feel sticky.
 const [query, setQuery] = useState('')
 const deferredQuery = useDeferredValue(query)

 // Likes are ids, and a track from a source exists nowhere else — it comes from the saved snapshot.
 const likedTracks = useMemo(
 () => liked.map((id) => trackById(id)).filter((track): track is Track => Boolean(track)),
 [liked, trackById],
 )

 const topPlayed = useMemo(
 () => Object.entries(plays)
 .filter(([, count]) => count > 0)
 .sort((a, b) => b[1] - a[1])
 .map(([id]) => trackById(id))
 .filter((track): track is Track => Boolean(track)),
 [plays, trackById],
 )

 // A library of a few hundred tracks stops being scrollable and starts being searchable: one
 // box filters both tabs by title and by both the main artist and the featured guest.
 const matches = (track: Track) => {
 const needle = deferredQuery.trim().toLowerCase()
 if (!needle) return true
 return (track.title + ' ' + track.artist + ' ' + featuredArtists(track).join(' ')).toLowerCase().includes(needle)
 }
 const shownLiked = useMemo(() => likedTracks.filter(matches), [likedTracks, deferredQuery])
 const shownHistory = useMemo(() => recentHistory.filter(matches), [recentHistory, deferredQuery])
 usePrewarm(tab === 'liked' ? shownLiked : shownHistory, prewarm)
 const filtering = query.trim().length > 0

 const totalDuration = likedTracks.reduce((sum, track) => sum + track.duration, 0)

 if (likedTracks.length === 0 && recentHistory.length === 0) {
 return (
 <div className="view">
 <section className="empty">
 <div className="empty__mark"><IconHeart size={40} strokeWidth={1.1} /></div>
 <h2 className="empty__title">{t('library.emptyTitle')}</h2>
 <p className="empty__text">{t('library.empty')}</p>
 <button className="playbtn playbtn--wide" onClick={() => setView('discover')}>
 <IconPlay size={17} />
 <span>{t('library.emptyCta')}</span>
 </button>
 <div className="empty__suggest">
 <span className="empty__label">{t('library.suggest')}</span>
 <div className="empty__grid">
 {knownTracks.slice(0, 4).map((track) => (
 <div key={track.id} className="empty__card">
 <Cover track={track} size={44} radius={9} />
 <span className="empty__cardtext">
 <strong>{track.title}</strong>
 <em>{track.artist}<FeaturedCredit track={track} className="library__feat" /></em>
 </span>
 <LikeButton trackId={track.id} track={track} size={15} />
 </div>
 ))}
 </div>
 </div>
 </section>
 </div>
 )
 }

 return (
 <div className="view">
 <div className="librarytabs" role="tablist" aria-label={t('library.title')}>
 <button
 type="button"
 role="tab"
 aria-selected={tab === 'liked'}
 className="librarytabs__tab"
 onClick={() => setTab('liked')}
 >
 <IconHeart size={14} filled={tab === 'liked'} />
 <span>{t('library.likedTab')}</span>
 <em>{likedTracks.length}</em>
 </button>
 <button
 type="button"
 role="tab"
 aria-selected={tab === 'history'}
 className="librarytabs__tab"
 onClick={() => setTab('history')}
 >
 <IconClock size={14} />
 <span>{t('library.historyTab')}</span>
 <em>{recentHistory.length}</em>
 </button>
 <ArtScaleControl className="librarytabs__size" />
 </div>


{(tab === 'liked' ? likedTracks.length : recentHistory.length) > 8 && (
<div className="libfilter">
<input
type="search"
className="libfilter__input"
value={query}
onChange={(event) => setQuery(event.target.value)}
placeholder={t('library.filter')}
aria-label={t('library.filter')}
onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setQuery('') } }}
/>
{filtering && (
<span className="libfilter__meta">
{t('library.filterCount').replace('{n}', String(tab === 'liked' ? shownLiked.length : shownHistory.length))}
<button type="button" className="libfilter__clear" aria-label={t('library.filterClear')} onClick={() => setQuery('')}>
<IconClose size={13} />
</button>
</span>
)}
</div>
)}
 {tab === 'liked' ? (
 likedTracks.length === 0 ? (
 <section className="empty empty--tab">
 <div className="empty__mark"><IconHeart size={34} strokeWidth={1.1} /></div>
 <h2 className="empty__title">{t('library.emptyTitle')}</h2>
 <p className="empty__text">{t('library.empty')}</p>
 <button className="playbtn playbtn--wide" onClick={() => setView('discover')}>
 <IconPlay size={17} />
 <span>{t('library.emptyCta')}</span>
 </button>
 </section>
 ) : (
 <>
 <header className="libhead">
 <div className="libhead__art">
 {likedTracks.slice(0, 4).map((track) => (
 <Cover key={track.id} track={track} size={64} radius={8} />
 ))}
 </div>
 <div className="libhead__text">
 <h2 className="libhead__title">{t('library.title')}</h2>
 <p className="libhead__meta">
 {likedTracks.length} {trackCount(t, locale, likedTracks.length)} · {Math.round(totalDuration / 60)} {t('common.min')}
 </p>
 </div>
  {/* Two ways into the same list: in the saved order, or mixed. Both build the queue
      top-to-bottom, so the next button follows exactly what the header promised. */}
  <div className="libhead__actions">
    <button className="playbtn playbtn--wide" onClick={() => playTrack(likedTracks[0], likedTracks, false)}>
      <IconPlay size={17} />
      <span>{t('library.playAllOrdered')}</span>
    </button>
    <button className="ghostbtn" onClick={() => playTrack(pickRandom(likedTracks), likedTracks, true)}>
      <IconShuffle size={16} />
      <span>{t('library.shuffleAll')}</span>
    </button>
  </div>
 </header>

 <div className="list">
 {shownLiked.map((track, index) => (
 <TrackRow key={track.id} track={track} index={index} queue={shownLiked} />
 ))}
 </div>
 {shownLiked.length === 0 && filtering && (
 <p className="libfilter__empty">{t('library.filterEmpty')}</p>
 )}

 {topPlayed.length > 0 && (
 <section className="history">
 <h2 className="h2">{t('stats.totalPlays')}</h2>
 <div className="history__row">
 {topPlayed.slice(0, 5).map((track) => (
 <button key={track.id} className="history__item" onClick={() => playTrack(track, topPlayed)}>
 <Cover track={track} size={44} radius={8} />
 <span className="history__text">
 <strong>{track.title}</strong>
 <em>{plays[track.id]} {t('common.plays')}</em>
 </span>
 </button>
 ))}
 </div>
 </section>
 )}
 </>
 )
 ) : recentHistory.length === 0 ? (
 <section className="empty empty--tab">
 <div className="empty__mark"><IconClock size={36} strokeWidth={1.1} /></div>
 <h2 className="empty__title">{t('library.historyEmptyTitle')}</h2>
 <p className="empty__text">{t('library.historyEmpty')}</p>
 <button className="playbtn playbtn--wide" onClick={() => setView('discover')}>
 <IconPlay size={17} />
 <span>{t('library.emptyCta')}</span>
 </button>
 </section>
 ) : (
 <>
 <header className="libhead">
 <div className="libhead__art">
 {recentHistory.slice(0, 4).map((track) => (
 <Cover key={track.id} track={track} size={64} radius={8} />
 ))}
 </div>
 <div className="libhead__text">
 <h2 className="libhead__title">{t('library.historyTitle')}</h2>
 <p className="libhead__meta">
 {recentHistory.length} {trackCount(t, locale, recentHistory.length)}
 </p>
 <button type="button" className="libhead__clear" onClick={clearHistory}>
 {t('library.historyClear')}
 </button>
 </div>
  <div className="libhead__actions">
    <button className="playbtn playbtn--wide" onClick={() => playTrack(recentHistory[0], recentHistory, false)}>
      <IconPlay size={17} />
      <span>{t('library.playAllOrdered')}</span>
    </button>
    <button className="ghostbtn" onClick={() => playTrack(pickRandom(recentHistory), recentHistory, true)}>
      <IconShuffle size={16} />
      <span>{t('library.shuffleAll')}</span>
    </button>
  </div>
 </header>

 <div className="list">
 {shownHistory.map((track, index) => (
 <TrackRow key={track.id} track={track} index={index} queue={shownHistory} />
 ))}
 </div>
 {shownHistory.length === 0 && filtering && (
 <p className="libfilter__empty">{t('library.filterEmpty')}</p>
 )}
 </>
 )}
 </div>
 )
}
