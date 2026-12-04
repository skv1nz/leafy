import { useMemo } from 'react'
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

export function Cover({ track, size = 64, radius = 12, playing = false, fluid = false, onPlay, className = '' }: Props) {
  const art = useMemo(() => artworkFor(track), [track.seed, track.artworkUrl])
  const box = fluid
    ? { width: '100%', height: 'auto', aspectRatio: '1 / 1' }
    : { width: size, height: size }
  return (
    <div
      className={`cover ${fluid ? 'cover--fluid' : ''} ${className}`}
      style={{ ...box, borderRadius: radius, ['--cover-shadow' as string]: art.palette.colors[0] }}
    >
      <img src={art.url} alt="" width={size} height={size} loading={className.includes('cover--tiny') || size <= 40 ? 'eager' : 'lazy'} decoding="async" draggable={false} />
      {onPlay && (
        <button className="cover__play" onClick={onPlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <IconPause size={18} /> : <IconPlay size={18} />}
        </button>
      )}
    </div>
  )
}
