import { memo } from 'react'
import { useStore } from '../state/store'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META, type Track } from '../data/types'
import { formatCount, formatTime } from '../lib/format'
import { Cover } from './Cover'
import { LikeButton } from './LikeButton'
import { PlaylistMenu } from './PlaylistMenu'
import { IconClose, IconDownload, IconPlay } from './Icons'
import { openDownload } from '../lib/downloadBus'
import { FeaturedCredit } from './FeaturedCredit'
import { primaryArtist } from '../lib/credits'

type Props = {
  track: Track
  index?: number
  queue?: Track[]
  showGenre?: boolean
  /** Tighter row for long discographies: smaller cover, no genre, no listener count. */
  dense?: boolean
  onRemove?: () => void
}

export const TrackRow = memo(function TrackRow({ track, index, queue, showGenre = true, dense = false, onRemove }: Props) {
  const { playTrack, currentId, playing, togglePlay, t, locale, openArtist, prewarm } = useStore()
  const isCurrent = currentId === track.id
  const genre = GENRE_LABELS[track.genre as GenreKey]?.[locale] ?? track.genre
  const listeners = track.monthlyListeners

  const streamable = track.source === 'soundcloud' || track.source === 'youtube'
  const externalOnly = track.source !== 'leefy' && !streamable && !track.previewUrl

  const activate = () => {
    if (externalOnly) {
      if (track.externalUrl) window.open(track.externalUrl, '_blank', 'noreferrer')
      return
    }
    if (isCurrent) togglePlay()
    else playTrack(track, queue)
  }

  return (
    <div
      className={`row${dense ? ' row--dense' : ''}${isCurrent ? ' is-current' : ''}`}
      role="button"
      tabIndex={0}
      onPointerEnter={() => prewarm(track)}
      onFocus={() => prewarm(track)}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          activate()
        }
      }}
    >
      <div className="row__lead">
        {typeof index === 'number' ? (
          <span className="row__index">{isCurrent && playing ? <span className="eqbars" aria-hidden="true"><i /><i /><i /></span> : String(index + 1).padStart(2, '0')}</span>
        ) : (
          <span className="row__index"><IconPlay size={13} /></span>
        )}
        <Cover track={track} size={dense ? 38 : 46} radius={dense ? 8 : 9} />
      </div>

      <div className="row__meta">
        <span className="row__title">{track.title}</span>
        <span className="row__sub">
          <button
            className="row__artist"
            onClick={(event) => {
              event.stopPropagation()
              openArtist(primaryArtist(track))
            }}
          >
            {track.artist}
          </button>
 <FeaturedCredit track={track} className="row__feat" />
          <em>·</em>
          {track.album}
        </span>
      </div>

      {showGenre && (
        <div className="row__genre">
          <span className="tag">{genre}</span>
          {track.source !== 'leefy' && (
            <span className="tag tag--source" style={{ ['--tag-color' as string]: SOURCE_META[track.source].color }}>
              {SOURCE_META[track.source].label}
            </span>
          )}
        </div>
      )}

      <div className="row__stats">
        {listeners > 0 && !dense && <span>{formatCount(listeners, locale)} {t('common.listeners')}</span>}
        <span className="row__time">{track.duration > 0 ? formatTime(track.duration) : '—'}</span>
      </div>

      <div className="row__actions">
        <button
          className="iconbtn"
          title={t('download.title')}
          aria-label={t('download.title')}
          onClick={(event) => {
            event.stopPropagation()
            openDownload(track)
          }}
        >
          <IconDownload size={16} />
        </button>
        <PlaylistMenu tracks={[track]} />
        {onRemove && (
          <button
            className="iconbtn"
            title={t('playlists.remove')}
            aria-label={t('playlists.remove')}
            onClick={(event) => {
              event.stopPropagation()
              onRemove()
            }}
          >
            <IconClose size={14} />
          </button>
        )}
        <LikeButton trackId={track.id} track={track} />
      </div>
    </div>
  )
})
