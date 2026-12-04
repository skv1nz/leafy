import { useMemo } from 'react'
import { useStore } from '../state/store'
import { artistKey, artistNames, buildArtist, type ArtistProfile } from '../data/artists'
import { readCatalogCache, type ArtistCatalog } from '../data/artistCatalog'
import { Cover } from '../components/Cover'
import { FollowButton } from '../components/FollowButton'
import { IconMic } from '../components/Icons'
import { formatCount } from '../lib/format'
import { artistCount } from '../i18n'

function ArtistCard({ profile, catalog }: { profile: ArtistProfile; catalog?: ArtistCatalog }) {
  const { t, locale, openArtist } = useStore()
  // Same rule as the artist page: real platform numbers when the catalogue has them, otherwise the
  // local aggregate this app can honestly compute.
  const metric = (catalog?.listeners ?? 0) > 0
    ? `${formatCount(catalog!.listeners!, locale)} ${t('artist.listeners')}`
    : (catalog?.followers ?? 0) > 0
      ? `${formatCount(catalog!.followers!, locale)} ${t('artist.followers')}`
      : `${formatCount(profile.listeners, locale)} ${t('artist.listeners')}`
  return (
    <article
      className="acard"
      role="button"
      tabIndex={0}
      onClick={() => openArtist(profile.name)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openArtist(profile.name)
        }
      }}
    >
      <div className="acard__art">
        <Cover track={profile.tracks[0]} size={120} radius={13} />
      </div>
      <div className="acard__text">
        <strong>{profile.name}</strong>
        <em>{metric}</em>
      </div>
      <FollowButton name={profile.name} />
    </article>
  )
}

export function ArtistsView() {
  const { t, locale, followedArtists, knownTracks, openArtist } = useStore()

  const followed = useMemo(
    () => followedArtists
      .map((name) => buildArtist(name, knownTracks))
      .filter((profile) => profile.tracks.length > 0),
    [followedArtists, knownTracks],
  )

  const cache = useMemo(() => readCatalogCache(), [followedArtists, knownTracks])

  const suggestions = useMemo(() => {
    const keys = new Set(followed.map((profile) => artistKey(profile.name)))
    return artistNames(knownTracks)
      .filter((name) => !keys.has(artistKey(name)))
      .map((name) => buildArtist(name, knownTracks))
      .filter((profile) => profile.tracks.length > 0)
  }, [followed, knownTracks])

  return (
    <div className="view">
      <header className="pagehead">
        <div className="pagehead__art">
          <span className="pagehead__mark"><IconMic size={30} strokeWidth={1.2} /></span>
        </div>
        <div className="pagehead__text">
          <h2 className="pagehead__title">{t('nav.artists')}</h2>
          <p className="pagehead__meta">
            {followed.length} {artistCount(t, locale, followed.length)}
          </p>
        </div>
      </header>

      {followed.length === 0 ? (
        <section className="empty empty--soft">
          <div className="empty__mark"><IconMic size={38} strokeWidth={1.1} /></div>
          <h2 className="empty__title">{t('artists.emptyTitle')}</h2>
          <p className="empty__text">{t('artists.empty')}</p>
          <button className="playbtn playbtn--wide" onClick={() => openArtist(artistNames(knownTracks)[0])}>
            <span>{t('artists.more')}</span>
          </button>
        </section>
      ) : (
        <div className="agrid">
          {followed.map((profile) => (
            <ArtistCard key={profile.name} profile={profile} catalog={cache[profile.name.trim().toLowerCase()]} />
          ))}
        </div>
      )}

      {suggestions.length > 0 && (
        <section className="shelf shelf--more">
          <header className="shelf__head">
            <h2 className="h2">{t('artists.more')}</h2>
          </header>
          <div className="agrid">
            {suggestions.slice(0, 8).map((profile) => <ArtistCard key={profile.name} profile={profile} />)}
          </div>
        </section>
      )}
    </div>
  )
}
