import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { Cover } from '../components/Cover'
import { IconClose, IconPlaylist, IconPlus, IconRepeat } from '../components/Icons'
import { trackCount } from '../i18n'
import { ArtScaleControl } from '../components/ArtScaleControl'

export function PlaylistsView() {
// Cards per page. The grid is cheap either way, but the first paint of a big library stays instant.
const PAGE = 60

 const { t, locale, playlists, createPlaylist, deletePlaylist, openPlaylist, trackById, artScale } = useStore()
 const [creating, setCreating] = useState(false)
 const [name, setName] = useState('')
 // Which card is waiting for a second press on its cross.
 const [confirming, setConfirming] = useState<string | null>(null)
 const confirmTimer = useRef(0)
 useEffect(() => () => window.clearTimeout(confirmTimer.current), [])
 // A card deleted anywhere else must not stay armed.
 useEffect(() => {
 if (confirming && !playlists.some((playlist) => playlist.id === confirming)) setConfirming(null)
 }, [playlists, confirming])

 const cards = useMemo(
 () => playlists.map((playlist) => ({
 playlist,
 tracks: playlist.trackIds
 .map((id) => trackById(id))
 .filter((track): track is Track => Boolean(track)),
 })),
 [playlists, trackById],
 )

 // Long collections are paged: a wall of three hundred cards repaints the whole grid on every hover.
 const [shown, setShown] = useState(PAGE)
 const visible = cards.slice(0, shown)

 const total = cards.reduce((sum, card) => sum + card.tracks.length, 0)
 // The card is a two-by-two mosaic; its tile size drives both the art and the grid floor,
 // so a large setting gets fewer, roomier columns instead of overflowing covers.
 const tile = artScale === 'large' ? 56 : artScale === 'compact' ? 30 : 42
 const gridStyle = {
 ['--pcard-min' as string]: artScale === 'large' ? '300px' : artScale === 'compact' ? '178px' : '230px',
 ['--pcard-tile' as string]: `${tile}px`,
 }

 const submit = () => {
 if (!name.trim()) return
 const id = createPlaylist(name)
 setName('')
 setCreating(false)
 openPlaylist(id)
 }

 return (
 <div className="view">
 <header className="pagehead">
 <div className="pagehead__art">
 <span className="pagehead__mark"><IconPlaylist size={30} strokeWidth={1.2} /></span>
 </div>
 <div className="pagehead__text">
 <h2 className="pagehead__title">{t('nav.playlists')}</h2>
 <p className="pagehead__meta">{total} {trackCount(t, locale, total)}</p>
 </div>
 <ArtScaleControl className="pagehead__size" />
 {creating ? (
 <form
 className="pagehead__form"
 onSubmit={(event) => {
 event.preventDefault()
 submit()
 }}
 >
 <input
 autoFocus
 value={name}
 onChange={(event) => setName(event.target.value)}
 placeholder={t('playlists.name')}
 maxLength={48}
 onKeyDown={(event) => {
 if (event.key === 'Escape') {
 setName('')
 setCreating(false)
 }
 }}
 />
 <button className="playbtn" type="submit" disabled={!name.trim()}>
 <IconPlus size={16} />
 <span>{t('playlists.create')}</span>
 </button>
 </form>
 ) : (
 <button className="playbtn playbtn--wide" onClick={() => setCreating(true)}>
 <IconPlus size={17} />
 <span>{t('playlists.create')}</span>
 </button>
 )}
 </header>

 {cards.length === 0 ? (
 <section className="empty empty--soft">
 <div className="empty__mark"><IconPlaylist size={38} strokeWidth={1.1} /></div>
 <h2 className="empty__title">{t('playlists.emptyTitle')}</h2>
 <p className="empty__text">{t('playlists.empty')}</p>
 </section>
 ) : (
 <div className="pcardgrid" style={gridStyle}>
 {visible.map(({ playlist, tracks }) => (
 <article
 key={playlist.id}
 className="pcard"
 role="button"
 tabIndex={0}
 onClick={() => { setConfirming(null); openPlaylist(playlist.id) }}
 onKeyDown={(event) => {
 if (event.key === 'Enter' || event.key === ' ') {
 event.preventDefault()
 openPlaylist(playlist.id)
 }
 }}
 >
 <div className={`pcard__art${playlist.cover ? ' pcard__art--cover' : ''}`}>
 {playlist.cover ? (
 <img className="pcard__cover" src={playlist.cover} alt="" loading="lazy" />
 ) : tracks.length === 0 ? (
 <span className="pcard__blank"><IconPlaylist size={24} /></span>
 ) : (
 Array.from({ length: 4 }, (_, index) => {
 const track = tracks[index]
 return track
 ? <Cover key={track.id} track={track} size={tile} radius={6} />
 : <span key={`slot-${index}`} className="pcard__slot" />
 })
 )}
 </div>
 <div className="pcard__text">
 <strong>
 {playlist.name}
 {playlist.repeat && (
 <span className="pcard__repeat" title={t('playlists.repeating')}>
 <IconRepeat size={11} />
 </span>
 )}
 </strong>
 <em>{tracks.length} {trackCount(t, locale, tracks.length)}</em>
 </div>
 <button
 className="iconbtn pcard__delete"
 title={confirming === playlist.id ? t('playlists.confirmDeleteHint') : t('playlists.delete')}
 aria-label={confirming === playlist.id ? t('playlists.confirmDeleteHint') : t('playlists.confirmDelete')}
 data-armed={confirming === playlist.id ? 'true' : 'false'}
 onClick={(event) => {
 event.stopPropagation()
 // A card goes on its second press, not its first: the cross sits right
 // beside the card, and one slip used to wipe a whole collection.
 if (confirming === playlist.id) {
 setConfirming(null)
 window.clearTimeout(confirmTimer.current)
 deletePlaylist(playlist.id)
 return
 }
 setConfirming(playlist.id)
 window.clearTimeout(confirmTimer.current)
 confirmTimer.current = window.setTimeout(() => setConfirming(null), 3000)
 }}
 onBlur={() => setConfirming(null)}
 >
 <IconClose size={14} />
 </button>
 </article>
 ))}
 </div>
 )}
 {cards.length > visible.length && (
 <div className="pager">
 <button className="ghostbtn" onClick={() => setShown((value) => value + PAGE)}>
 <IconPlus size={15} />
 <span>{t('common.showMore')}</span>
 <em>{cards.length - visible.length}</em>
 </button>
 </div>
 )}
 </div>
 )
}
