import { useMemo } from 'react'
import { useStore } from '../state/store'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META, type SourceId, type Track } from '../data/types'
import { formatCount } from '../lib/format'
import { Cover } from '../components/Cover'
import { TrackRow } from '../components/TrackRow'
import { LikeButton } from '../components/LikeButton'
import { FeaturedCredit } from '../components/FeaturedCredit'
import { IconPlay, IconStats } from '../components/Icons'

export function StatsView() {
 const { t, locale, plays, playTrack, trackById, liked, history, knownTracks, setView } = useStore()

 const totals = useMemo(() => {
 const entries = Object.entries(plays).filter(([id, count]) => count > 0 && Boolean(trackById(id)))
 const total = entries.reduce((sum, [, count]) => sum + count, 0)
 return { total, unique: entries.length }
 }, [plays, trackById])

 const genres = useMemo(() => {
 const counter = new Map<GenreKey, number>()
 for (const [id, count] of Object.entries(plays)) {
 const track = trackById(id)
 if (!track) continue
 counter.set(track.genre as GenreKey, (counter.get(track.genre as GenreKey) ?? 0) + count)
 }
 if (counter.size === 0) {
 for (const track of knownTracks) counter.set(track.genre as GenreKey, (counter.get(track.genre as GenreKey) ?? 0) + 1)
 }
 return [...counter.entries()].filter(([genre]) => genre in GENRE_LABELS).sort((a, b) => b[1] - a[1]).slice(0, 6)
 }, [plays, knownTracks, trackById])

 const artists = useMemo(() => {
 const counter = new Map<string, number>()
 for (const [id, count] of Object.entries(plays)) {
 const track = trackById(id)
 if (!track) continue
 const name = track.mainArtist ?? track.artist
 counter.set(name, (counter.get(name) ?? 0) + count)
 }
 if (counter.size === 0) {
 for (const track of knownTracks) {
 const name = track.mainArtist ?? track.artist
 counter.set(name, (counter.get(name) ?? 0) + 1)
 }
 }
 return [...counter.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
 }, [plays, knownTracks, trackById])

 const sources = useMemo(() => {
 const counter = new Map<SourceId, number>()
 for (const track of knownTracks) counter.set(track.source, (counter.get(track.source) ?? 0) + 1)
 return [...counter.entries()].sort((a, b) => b[1] - a[1])
 }, [knownTracks])

 const recent = useMemo(() => {
 const seen = new Set<string>()
 const out: Track[] = []
 for (const item of history) {
 const id = item.id
 if (seen.has(id)) continue
 seen.add(id)
 const track = trackById(id)
 if (track) out.push(track)
 if (out.length >= 8) break
 }
 return out
 }, [history, trackById])

 const topTrack = useMemo(() => {
 const entries = Object.entries(plays).sort((a, b) => b[1] - a[1])
 for (const [id] of entries) {
 const track = trackById(id)
 if (track) return track
 }
 return recent[0] ?? knownTracks[0]
 }, [plays, trackById, recent, knownTracks])

 const genreMax = genres[0]?.[1] ?? 1
 const artistMax = artists[0]?.[1] ?? 1
 const sourceMax = sources[0]?.[1] ?? 1
 const topGenre = genres[0]?.[0] as GenreKey | undefined

 if (knownTracks.length === 0) {
 return (
 <div className="view view--stats">
 <section className="empty">
 <div className="empty__mark"><IconStats size={40} strokeWidth={1.1} /></div>
 <h2 className="empty__title">{t('stats.emptyTitle')}</h2>
 <p className="empty__text">{t('stats.empty')}</p>
 <button className="playbtn playbtn--wide" onClick={() => setView('discover')}>
 <IconPlay size={17} />
 <span>{t('stats.find')}</span>
 </button>
 </section>
 </div>
 )
 }

 const topArtist = artists[0]?.[0]

 return (
 <div className="view view--stats">
 <p className="lede">{t('stats.subtitle')}</p>

 <div className="statgrid">
 <article className="stat">
 <span className="stat__label">{t('stats.known')}</span>
 <strong className="stat__value">{knownTracks.length}</strong>
 <span className="stat__foot">{t('stats.sourcesCount')} {sources.length}</span>
 </article>
 <article className="stat">
 <span className="stat__label">{t('stats.plays')}</span>
 <strong className="stat__value">{formatCount(totals.total, locale)}</strong>
 <span className="stat__foot">{totals.unique} {t('stats.uniqueTracks')}</span>
 </article>
 <article className="stat">
 <span className="stat__label">{t('stats.favorites')}</span>
 <strong className="stat__value">{liked.length}</strong>
 <span className="stat__foot">{t('stats.likedFoot')}</span>
 </article>
 <article className="stat">
 <span className="stat__label">{t('stats.topGenre')}</span>
 <strong className="stat__value stat__value--text">{topGenre ? GENRE_LABELS[topGenre][locale] : '—'}</strong>
 <span className="stat__foot">{topArtist ?? '—'}</span>
 </article>
 </div>

 <div className="statbody">
 <section className="chartcard">
 <header className="shelf__head">
 <div><h2 className="h2">{t('stats.yourListening')}</h2><p className="shelf__sub">{t('stats.yourListeningHint')}</p></div>
 </header>
 {topTrack ? (
 <div className="topcard">
 <Cover track={topTrack} size={168} radius={14} />
 <div className="topcard__body">
 <h3 className="topcard__title">{topTrack.title}</h3>
 <p className="topcard__artist">{topTrack.artist}<FeaturedCredit track={topTrack} className="topcard__feat" /> · {topTrack.album}</p>
 <div className="topcard__stats">
 {typeof topTrack.monthlyListeners === 'number' && topTrack.monthlyListeners > 0 && (
 <span><strong>{formatCount(topTrack.monthlyListeners, locale)}</strong> {t('common.listeners')}</span>
 )}
 <span><strong>{plays[topTrack.id] ?? 0}</strong> {t('stats.yourPlays')}</span>
 <span>{SOURCE_META[topTrack.source].label}</span>
 </div>
 <div className="topcard__actions">
 <button className="btn btn--primary" onClick={() => playTrack(topTrack, knownTracks)}>
 <IconPlay size={15} />
 {t('common.listen')}
 </button>
 <LikeButton trackId={topTrack.id} track={topTrack} />
 </div>
 </div>
 </div>
 ) : (
 <p className="note">{t('stats.noPlays')}</p>
 )}
 </section>

 <section className="platforms">
 <header className="shelf__head">
 <h2 className="h2">{t('stats.byGenre')}</h2>
 </header>
 <div className="platforms__list">
 {genres.length === 0 && <p className="note">{t('stats.noData')}</p>}
 {genres.map(([genre, value]) => (
 <div className="platformbar" key={genre}>
 <span className="platformbar__name">{GENRE_LABELS[genre][locale]}</span>
 <div className="platformbar__track">
 <div className="platformbar__fill" style={{ width: ((value / genreMax) * 100) + '%' }} />
 </div>
 <span className="platformbar__value">{value}</span>
 </div>
 ))}
 </div>
 </section>
 </div>

 <section className="split">
 <div className="split__main">
 <header className="shelf__head">
 <div><h2 className="h2">{t('stats.recent')}</h2><p className="shelf__sub">{t('stats.recentHint')}</p></div>
 </header>
 {recent.length === 0 ? <p className="note">{t('stats.noHistory')}</p> : (
 <div className="list">
 {recent.map((track, index) => (
 <TrackRow key={track.id} track={track} index={index} queue={recent} showGenre />
 ))}
 </div>
 )}
 </div>
 <aside className="split__side">
 <h2 className="h2">{t('stats.byArtist')}</h2>
 <div className="platforms__list">
 {artists.map(([name, value]) => (
 <div className="platformbar" key={name}>
 <span className="platformbar__name">{name}</span>
 <div className="platformbar__track">
 <div className="platformbar__fill" style={{ width: ((value / artistMax) * 100) + '%' }} />
 </div>
 <span className="platformbar__value">{value}</span>
 </div>
 ))}
 </div>

 <h2 className="h2 stats__sources">{t('stats.bySource')}</h2>
 <div className="platforms__list">
 {sources.map(([id, value]) => {
 const meta = SOURCE_META[id]
 return (
 <div className="platformbar" key={id}>
 <span className="platformbar__name"><i style={{ background: meta.color }} />{meta.label}</span>
 <div className="platformbar__track">
 <div className="platformbar__fill" style={{ width: ((value / sourceMax) * 100) + '%', background: meta.color }} />
 </div>
 <span className="platformbar__value">{value}</span>
 </div>
 )
 })}
 </div>
 </aside>
 </section>
 </div>
 )
}