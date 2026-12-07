import { useMemo, useState } from 'react'
import type { Track } from '../data/types'
import { artworkFor } from '../lib/artwork'
import { IconPause, IconPlay } from './Icons'

type Props = {
  track: Track
  size?: number
  radius?: number
  playing?: boolean
  fluid?: boolean
  onPlay?: () => void
  className?: string
}

type ArtStatus = { key: string; loaded: boolean; failed: boolean }

export function Cover({ track, size = 64, radius = 12, playing = false, fluid = false, onPlay, className = '' }: Props) {
  const art = useMemo(() => artworkFor(track), [track.seed, track.artworkUrl])
  // The generated cover doubles as the placeholder: it is a local data URL, so it is on screen
  // in the same frame as the title. Without it the box either showed the previous track until
  // the new image decoded, or (when the URL expired) stayed blank.
  const fallback = useMemo(() => artworkFor({ ...track, artworkUrl: undefined }), [track.seed])
  const remote = track.artworkUrl ?? ''
  const artKey = track.seed + '|' + remote
  const [status, setStatus] = useState<ArtStatus>({ key: artKey, loaded: !remote, failed: false })
  const current = status.key === artKey ? status : { key: artKey, loaded: !remote, failed: false }
  const showRemote = Boolean(remote) && !current.failed
  const source = showRemote ? art.url : fallback.url
  const palette = showRemote && current.loaded ? art.palette : fallback.palette
  const box = fluid
    ? { width: '100%', height: 'auto', aspectRatio: '1 / 1' }
    : { width: size, height: size }
  return (
    <div
      className={`cover ${fluid ? 'cover--fluid' : ''} ${className}`}
      style={{
        ...box,
        borderRadius: radius,
        backgroundImage: `url("${fallback.url}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        ['--cover-shadow' as string]: palette.colors[0],
      }}
    >
      <img
        key={source}
        src={source}
        alt=""
        width={size}
        height={size}
        loading={className.includes('cover--tiny') || size <= 40 ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
        style={{ opacity: showRemote && !current.loaded ? 0 : 1, transition: 'opacity 180ms ease' }}
        onLoad={() => setStatus({ key: artKey, loaded: true, failed: false })}
        onError={() => setStatus({ key: artKey, loaded: false, failed: showRemote })}
      />
      {onPlay && (
        <button className="cover__play" onClick={onPlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <IconPause size={18} /> : <IconPlay size={18} />}
        </button>
      )}
    </div>
  )
}
