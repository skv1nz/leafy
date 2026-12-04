import { Fragment, memo } from 'react'
import type { Track } from '../data/types'
import { featuredArtists } from '../lib/credits'
import { useStore } from '../state/store'

type Props = {
  track: Track
  className?: string
}

/**
 * The guest credit that sits right after the artist. Kept as one small component so every
 * surface shows the same names and the parser result stays cached per track.
 */
export const FeaturedCredit = memo(function FeaturedCredit({ track, className }: Props) {
  const { openArtist } = useStore()
  const names = featuredArtists(track)
  if (names.length === 0) return null
  const text = names.join(', ')
  return (
    <span className={`feat${className ? ` ${className}` : ''}`} title={`feat. ${text}`}>
      <span className="feat__label">feat.</span>{' '}
      {names.map((name, index) => (
        <Fragment key={`${name}-${index}`}>
          {index > 0 && ', '}
          <button
            type="button"
            className="feat__name"
            onClick={(event) => {
              event.stopPropagation()
              openArtist(name)
            }}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {name}
          </button>
        </Fragment>
      ))}
    </span>
  )
})
