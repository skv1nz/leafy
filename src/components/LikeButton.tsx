import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { IconHeart } from './Icons'

// The track is optional but valuable: when it is a source track, this is the only moment the app
// has its title, artwork and stream link, so it gets saved together with the like.
export function LikeButton({ trackId, track, size = 18 }: { trackId: string; track?: Track; size?: number }) {
  const { isLiked, toggleLike, t } = useStore()
  const liked = isLiked(trackId)
  return (
    <button
      className={`iconbtn iconbtn--like${liked ? ' is-liked' : ''}`}
      onClick={(event) => {
        event.stopPropagation()
        toggleLike(trackId, track)
      }}
      aria-pressed={liked}
      aria-label={liked ? t('player.liked') : t('player.like')}
      title={liked ? t('player.liked') : t('player.like')}
    >
      <IconHeart size={size} filled={liked} />
    </button>
  )
}
