import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { IconCheck, IconNext, IconPlus, IconQueue } from './Icons'

type Props = { tracks: Track[]; label?: string }

/**
 * The plus on a track (or on a whole album). One track can be in as many playlists as the listener
 * wants, so every row here is a checkbox rather than a "move" action.
 */
export function PlaylistMenu({ tracks, label }: Props) {
  const { t, playlists, addTracksToPlaylist, toggleTrackInPlaylist, createPlaylist, enqueue } = useStore()
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const [name, setName] = useState('')
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || btnRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = () => {
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) {
      const width = 272
      setPos({
        top: Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 430)),
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
      })
    }
    setOpen((state) => !state)
  }

  const create = () => {
    const id = createPlaylist(name)
    addTracksToPlaylist(id, tracks)
    setName('')
    setOpen(false)
  }

  return (
    <>
      <button
        ref={btnRef}
        className={`iconbtn iconbtn--add${label ? ' iconbtn--wide' : ''}`}
        title={t('menu.addToPlaylist')}
        aria-label={t('menu.addToPlaylist')}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation()
          toggle()
        }}
      >
        <IconPlus size={15} />
        {label && <span>{label}</span>}
      </button>
      {open && createPortal(
        <div className="pmenu" style={{ top: pos.top, left: pos.left }} ref={panelRef} role="dialog" aria-label={t('menu.actions')}>
 <span className="pmenu__hint">{t('menu.queueHint')}</span>
 <button
 className="pmenu__action"
 onClick={() => {
 enqueue(tracks, 'next')
 setOpen(false)
 }}
 >
 <IconNext size={14} />
 <span>{t('queue.playNext')}</span>
 </button>
 <button
 className="pmenu__action"
 onClick={() => {
 enqueue(tracks, 'last')
 setOpen(false)
 }}
 >
 <IconQueue size={14} />
 <span>{t('queue.add')}</span>
 </button>
 <span className="pmenu__hint pmenu__hint--gap">{t('menu.addToPlaylist')}</span>
          <span className="pmenu__hint">{t('menu.hint')}</span>
          {playlists.length === 0 && <p className="pmenu__empty">{t('menu.noPlaylists')}</p>}
          <div className="pmenu__list">
            {playlists.map((playlist) => {
              const included = tracks.every((track) => playlist.trackIds.includes(track.id))
              return (
                <button
                  key={playlist.id}
                  className={`pmenu__item${included ? ' is-on' : ''}`}
                  onClick={() => {
                    if (included) tracks.forEach((track) => toggleTrackInPlaylist(playlist.id, track))
                    else addTracksToPlaylist(playlist.id, tracks)
                  }}
                >
                  <span className="pmenu__check">{included && <IconCheck size={12} />}</span>
                  <span className="pmenu__name">{playlist.name}</span>
                  <em>{playlist.trackIds.length}</em>
                </button>
              )
            })}
          </div>
          <form
            className="pmenu__new"
            onSubmit={(event) => {
              event.preventDefault()
              if (name.trim()) create()
            }}
          >
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('menu.newPlaylist')}
              maxLength={48}
            />
            <button type="submit" aria-label={t('playlists.create')} disabled={!name.trim()}>
              <IconPlus size={14} />
            </button>
          </form>
        </div>,
        document.body,
      )}
    </>
  )
}
