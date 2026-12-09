import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { Cover } from '../components/Cover'
import { IconCheck, IconClose, IconPlay, IconPlaylist, IconRepeat } from '../components/Icons'
import { playlistCoverFromFile } from '../lib/playlistCover'
import { TrackRow } from '../components/TrackRow'
import { ArtScaleControl } from '../components/ArtScaleControl'
import { trackCount } from '../i18n'
import { featuredArtists } from '../lib/credits'
import { usePrewarm } from '../lib/usePrewarm'

export function PlaylistView() {
  const {
    t, locale, playlists, playlistId, trackById, playTrack, deletePlaylist, toggleTrackInPlaylist,
    setView, togglePlaylistRepeat, renamePlaylist, setPlaylistCover, prewarm,
  } = useStore()
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [coverError, setCoverError] = useState('')
 // Long playlists are scrolled track by track otherwise: the same deferred filter as the library
 // keeps a hundred-row list reachable without making the input lag behind the keyboard.
 const [query, setQuery] = useState('')
 const deferredQuery = useDeferredValue(query)
  const coverInputRef = useRef<HTMLInputElement | null>(null)

  const playlist = playlists.find((item) => item.id === playlistId)
  const tracks = useMemo(
    () => (playlist?.trackIds ?? [])
      .map((id) => trackById(id))
      .filter((track): track is Track => Boolean(track)),
    [playlist, trackById],
  )

  useEffect(() => {
    setRenaming(false)
    setDraft('')
    setCoverError('')
 setQuery('')
  }, [playlistId])

// A long mix turns into scrolling otherwise: the same deferred filter as the library keeps
// every track reachable by title, artist or guest without blocking the input.
const needle = deferredQuery.trim().toLowerCase()
const matches = (track: Track) => !needle || (track.title + ' ' + track.artist + ' ' + featuredArtists(track).join(' ')).toLowerCase().includes(needle)
const shownTracks = useMemo(() => tracks.filter(matches), [tracks, deferredQuery])
usePrewarm(shownTracks, prewarm)
const filtering = query.trim().length > 0

  if (!playlist) {
    return (
      <div className="view">
        <section className="empty empty--soft">
          <div className="empty__mark"><IconPlaylist size={38} strokeWidth={1.1} /></div>
          <h2 className="empty__title">{t('playlists.emptyTitle')}</h2>
          <button className="playbtn playbtn--wide" onClick={() => setView('playlists')}>
            <IconPlaylist size={16} />
            <span>{t('nav.playlists')}</span>
          </button>
        </section>
      </div>
    )
  }

  const totalDuration = tracks.reduce((sum, track) => sum + track.duration, 0)

  const startRename = () => {
    setDraft(playlist.name)
    setRenaming(true)
  }

  const commitRename = () => {
    const clean = draft.trim()
    if (clean) renamePlaylist(playlist.id, clean)
    setRenaming(false)
  }

  const pickCover = async (file: File | undefined) => {
    if (!file) return
    try {
      const cover = await playlistCoverFromFile(file)
      setPlaylistCover(playlist.id, cover)
      setCoverError('')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      setCoverError(message === 'large' || message === 'gif' ? t('playlists.coverLarge') : t('playlists.coverFormat'))
    }
  }

  return (
    <div className="view">
      <button className="pageback" onClick={() => setView('playlists')}>
        <span aria-hidden="true">←</span>
        {t('nav.playlists')}
      </button>

      <header className="libhead">
        <div className="libhead__art libhead__art--cover">
          <button
            type="button"
            className="libhead__coverbtn"
            onClick={() => coverInputRef.current?.click()}
            title={t('playlists.changeCover')}
            aria-label={t('playlists.changeCover')}
          >
            {playlist.cover ? (
              <img className="libhead__coverimg" src={playlist.cover} alt="" />
            ) : (
              <span className="libhead__mosaic">
                {tracks.length === 0 ? (
                  <span className="pcard__blank"><IconPlaylist size={26} /></span>
                ) : (
                  tracks.slice(0, 4).map((track) => <Cover key={track.id} track={track} size={64} radius={8} />)
                )}
              </span>
            )}
            <span className="libhead__coverhint">{t('playlists.changeCover')}</span>
          </button>
          <input
            ref={coverInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void pickCover(file)
            }}
          />
        </div>
        <div className="libhead__text">
          {renaming ? (
            <form
              className="libhead__rename"
              onSubmit={(event) => {
                event.preventDefault()
                commitRename()
              }}
            >
              <input
                autoFocus
                className="libhead__renameinput"
                value={draft}
                maxLength={48}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setRenaming(false)
                    setDraft('')
                  }
                }}
                aria-label={t('playlists.rename')}
              />
              <button className="iconbtn" type="submit" title={t('playlists.rename')} aria-label={t('playlists.rename')}>
                <IconCheck size={15} />
              </button>
              <button
                className="iconbtn"
                type="button"
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => {
                  setRenaming(false)
                  setDraft('')
                }}
              >
                <IconClose size={14} />
              </button>
            </form>
          ) : (
            <h2 className="libhead__title">
              <button
                type="button"
                className="libhead__titlebtn"
                onClick={startRename}
                title={t('playlists.rename')}
              >
                {playlist.name}
              </button>
            </h2>
          )}
          <p className="libhead__meta">
            {tracks.length} {trackCount(t, locale, tracks.length)} · {Math.round(totalDuration / 60)} {t('common.min')}
          </p>
          <div className="libhead__tools">
            <button type="button" className="libhead__tool" onClick={startRename}>
              {t('playlists.rename')}
            </button>
            <button type="button" className="libhead__tool" onClick={() => coverInputRef.current?.click()}>
              {playlist.cover ? t('playlists.changeCover') : t('playlists.cover')}
            </button>
            {playlist.cover && (
              <button type="button" className="libhead__tool" onClick={() => setPlaylistCover(playlist.id)}>
                {t('playlists.removeCover')}
              </button>
            )}
          </div>
          {coverError && <p className="libhead__error" role="alert">{coverError}</p>}
        </div>
        {tracks.length > 0 && (
          <>
            <button
              className={`iconbtn iconbtn--repeat${playlist.repeat ? ' is-on' : ''}`}
              onClick={() => togglePlaylistRepeat(playlist.id)}
              aria-pressed={Boolean(playlist.repeat)}
              title={playlist.repeat ? t('playlists.repeating') : t('playlists.repeat')}
              aria-label={playlist.repeat ? t('playlists.repeating') : t('playlists.repeat')}
            >
              <IconRepeat size={17} />
            </button>
            <button className="playbtn playbtn--wide" onClick={() => playTrack(tracks[0], tracks)}>
              <IconPlay size={17} />
              <span>{t('playlists.playAll')}</span>
            </button>
          </>
        )}
        <ArtScaleControl className="libhead__size" />
        <button
          className="iconbtn"
          title={t('playlists.delete')}
          aria-label={t('playlists.delete')}
          onClick={() => {
            deletePlaylist(playlist.id)
            setView('playlists')
          }}
        >
          <IconClose size={15} />
        </button>
      </header>

      {tracks.length === 0 ? (
        <section className="empty empty--soft">
          <h2 className="empty__title">{t('playlists.emptyList')}</h2>
          <p className="empty__text">{t('playlists.emptyListHint')}</p>
        </section>
      ) : (
 <>
 {tracks.length > 8 && (
 <div className="libfilter">
 <input
 type="search"
 className="libfilter__input"
 value={query}
 onChange={(event) => setQuery(event.target.value)}
 placeholder={t('playlists.filter')}
 aria-label={t('playlists.filter')}
 onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setQuery('') } }}
 />
 {filtering && (
 <span className="libfilter__meta">
 {t('library.filterCount').replace('{n}', String(shownTracks.length))}
 <button type="button" className="libfilter__clear" aria-label={t('library.filterClear')} onClick={() => setQuery('')}>
 <IconClose size={13} />
 </button>
 </span>
 )}
 </div>
 )}
 <div className="list">
 {shownTracks.map((track, index) => (
 <TrackRow
 key={track.id}
 track={track}
 index={index}
 queue={shownTracks}
 onRemove={() => toggleTrackInPlaylist(playlist.id, track)}
 />
 ))}
 </div>
 {shownTracks.length === 0 && filtering && (
 <p className="libfilter__empty">{t('playlists.filterEmpty')}</p>
 )}
 </>
 )}
 </div>
  )
}
