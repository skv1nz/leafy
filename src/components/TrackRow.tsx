import { memo } from 'react'
import { useStore } from '../state/store'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META, type Track } from '../data/types'
import { formatCount, formatTime } from '../lib/format'
import { Cover } from './Cover'
import { LikeButton } from './LikeButton'
import { PlaylistMenu } from './PlaylistMenu'
import { IconClose, IconDownload, IconPlay, IconThumbDown } from './Icons'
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
  /** Reject this row from the wave; other track lists leave the action out. */
  onDislike?: () => void
}

export const TrackRow = memo(function TrackRow({ track, index, queue, showGenre = true, dense = false, onRemove, onDislike }: Props) {
  const { playTrack, currentId, playing, togglePlay, t, locale, openArtist, prewarm, artScale } = useStore()
  const isCurrent = currentId === track.id
  const genre = GENRE_LABELS[track.genre as GenreKey]?.[locale] ?? track.genre
  const listeners = track.monthlyListeners
  // One preference, three sizes: the row tells the cover how much room it gets, and the
  // grid keeps its line height in step so a large cover never knocks the meta off centre.
  const coverSize = artScale === 'large' ? 60 : artScale === 'compact' ? 34 : 46
  const denseSize = artScale === 'large' ? 44 : artScale === 'compact' ? 30 : 38
  const coverRadius = artScale === 'large' ? 11 : artScale === 'compact' ? 7 : 9

  const activate = () => {
    if (isCurrent) togglePlay()
    else playTrack(track, queue)
  }

  return (
    <div
      className={`row row--art-${artScale}${dense ? ' row--dense' : ''}${isCurrent ? ' is-current' : ''}`}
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
        <Cover track={track} size={dense ? denseSize : coverSize} radius={dense ? Math.max(6, coverRadius - 1) : coverRadius} />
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
        {onDislike && (
          <button
            className="iconbtn"
            title={t('discover.notForMe')}
            aria-label={t('discover.notForMe')}
            onClick={(event) => {
              event.stopPropagation()
              onDislike()
            }}
          >
            <IconThumbDown size={16} />
          </button>
        )}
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
