import { useStore } from '../state/store'
import { IconHeart } from './Icons'

type Props = { name: string; size?: number; withLabel?: boolean }

export function FollowButton({ name, size = 15, withLabel = false }: Props) {
  const { t, isArtistFollowed, toggleArtist } = useStore()
  const followed = isArtistFollowed(name)
  const label = followed ? t('artists.followed') : t('artists.follow')
  return (
    <button
      className={`iconbtn iconbtn--like${followed ? ' is-liked' : ''}${withLabel ? ' iconbtn--wide' : ''}`}
      aria-pressed={followed}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        toggleArtist(name)
      }}
    >
      <IconHeart size={size} filled={followed} />
      {withLabel && <span>{label}</span>}
    </button>
  )
}
