import { useMemo, useState } from 'react'
import type { Track } from '../data/types'
import { artworkFor } from '../lib/artwork'
import { paletteFromSeed } from '../lib/color'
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
  const remote = track.artworkUrl ?? ''
  // A cover that already has a remote image never needs a 384 px generated jpeg behind it: the
  // old fallback drew one canvas per row, which made opening a 300-track library pay for
  // hundreds of gradients before the first paint. A palette gradient is free and still prevents
  // a blank grey box while the remote image decodes.
  const fallback = useMemo(
    () => (remote ? null : artworkFor({ ...track, artworkUrl: undefined })),
    [track.seed, remote],
  )
  const base = useMemo(() => paletteFromSeed(track.seed), [track.seed])
  const artKey = track.seed + '|' + remote
  const [status, setStatus] = useState<ArtStatus>({ key: artKey, loaded: !remote, failed: false })
  const current = status.key === artKey ? status : { key: artKey, loaded: !remote, failed: false }
  const showRemote = Boolean(remote) && !current.failed
  const source = showRemote ? art.url : fallback?.url ?? ''
  const palette = showRemote && current.loaded ? art.palette : fallback?.palette ?? base
  const placeholder = `radial-gradient(circle at 26% 22%, ${base.colors[0]} 0%, transparent 58%), radial-gradient(circle at 78% 78%, ${base.colors[2]} 0%, transparent 62%), linear-gradient(135deg, ${base.base}, ${base.colors[1]})`
  const box = fluid
    ? { width: '100%', height: 'auto', aspectRatio: '1 / 1' }
    : { width: size, height: size }
  return (
    <div
      className={`cover ${fluid ? 'cover--fluid' : ''} ${className}`}
      style={{
        ...box,
        borderRadius: radius,
        backgroundImage: placeholder,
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
