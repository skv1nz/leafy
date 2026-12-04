import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { Cover } from './Cover'
import { LikeButton } from './LikeButton'
import { FeaturedCredit } from './FeaturedCredit'

type Props = {
  title: string
  subtitle?: string
  tracks: Track[]
  onOpen?: () => void
  size?: number
}

export function Shelf({ title, subtitle, tracks, onOpen, size = 148 }: Props) {
  const { playTrack, currentId, playing } = useStore()
  if (tracks.length === 0) return null
  return (
    <section className="shelf">
      <header className="shelf__head">
        <div>
          <h2 className="h2">{title}</h2>
          {subtitle && <p className="shelf__sub">{subtitle}</p>}
        </div>
        {onOpen && (
          <button className="textbtn" onClick={onOpen}>
            {tracks.length > 6 ? '6+' : tracks.length}
          </button>
        )}
      </header>
      <div className="shelf__row">
        {tracks.map((track) => {
          const isCurrent = currentId === track.id
          return (
            <article className={`shelf__item${isCurrent ? ' is-current' : ''}`} key={track.id}>
              <div className="shelf__art">
                <Cover
                  track={track}
                  size={size}
                  radius={10}
                  playing={isCurrent && playing}
                  onPlay={() => playTrack(track, tracks)}
                />
                <LikeButton trackId={track.id} track={track} size={16} />
              </div>
              <button className="shelf__title" onClick={() => playTrack(track, tracks)}>{track.title}</button>
              <span className="shelf__artist">{track.artist}<FeaturedCredit track={track} className="shelf__feat" /></span>
            </article>
          )
        })}
      </div>
    </section>
  )
}
