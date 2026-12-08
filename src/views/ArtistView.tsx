import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { buildArtist, leafyListeners, type ArtistAlbum } from '../data/artists'
import { normalizeTitle, type ArtistStat } from '../data/artistCatalog'
import { SOURCE_META, type SourceId, type Track } from '../data/types'
import { Cover } from '../components/Cover'
import { FollowButton } from '../components/FollowButton'
import { PlaylistMenu } from '../components/PlaylistMenu'
import { TrackRow } from '../components/TrackRow'
import { ArtScaleControl } from '../components/ArtScaleControl'
import { IconMic, IconPlay, IconShuffle } from '../components/Icons'
import { formatCount } from '../lib/format'
import { albumCount, trackCount } from '../i18n'

type Tab = 'tracks' | 'albums'
type SortKey = 'popular' | 'plays' | 'alpha' | 'date'

function releasedAt(track: Track): number {
  if (track.releaseDate) {
    const parsed = Date.parse(/^\d{4}$/.test(track.releaseDate) ? track.releaseDate + '-01-15' : track.releaseDate)
    if (!Number.isNaN(parsed)) return parsed
  }
  return Date.UTC(track.year || 1970, 0, 1)
}

function AlbumRow({ album, label, open, onToggle }: { album: ArtistAlbum; label: string; open: boolean; onToggle: () => void }) {
  const { t, locale } = useStore()
  return (
    <article className={`album${open ? ' is-open' : ''}`}>
      <header className="album__head">
        <button className="album__toggle" onClick={onToggle} aria-expanded={open}>
          <Cover track={album.tracks[0]} size={40} radius={7} />
          <span className="album__text">
            <strong>{label}</strong>
            <em>
              {album.year} · {album.tracks.length} {trackCount(t, locale, album.tracks.length)}
            </em>
          </span>
          <span className="album__chevron" aria-hidden="true">▸</span>
        </button>
        <PlaylistMenu tracks={album.tracks} />
      </header>
      {open && (
        <div className="list list--dense album__list">
          {album.tracks.map((track, index) => (
            <TrackRow key={track.id} track={track} index={index} queue={album.tracks} dense showGenre={false} />
          ))}
        </div>
      )}
    </article>
  )
}

export function ArtistView() {
  const {
    t, locale, artistName, knownTracks, playTrack, backFromArtist, loadArtistCatalog,
    artistCatalog, artistLoading, artistFailed, plays,
  } = useStore()
  const [tab, setTab] = useState<Tab>('tracks')
  const [sort, setSort] = useState<SortKey>('popular')
  const [openAlbums, setOpenAlbums] = useState<Record<string, boolean>>({})
  const [showAll, setShowAll] = useState(false)
  const [showAllAlbums, setShowAllAlbums] = useState(false)
 const [sourceOnly, setSourceOnly] = useState<'all' | SourceId>('all')

  useEffect(() => {
    if (artistName) loadArtistCatalog(artistName)
  }, [artistName, loadArtistCatalog])

  useEffect(() => {
    setTab('tracks')
    setSort('popular')
    setShowAll(false)
    setShowAllAlbums(false)
    setOpenAlbums({})
  }, [artistName])

  const known = useMemo(
    () => (artistName ? buildArtist(artistName, knownTracks) : null),
    [artistName, knownTracks],
  )

  const catalog = artistCatalog && artistName && artistCatalog.key === artistName.trim().toLowerCase() ? artistCatalog : null

  const profile = useMemo(() => {
    if (!artistName) return null
    // A platform catalogue is the artist's real discography: it replaces the local
    // aggregate instead of mixing two timelines on one page.
    if (catalog && catalog.tracks.length > 0) return buildArtist(artistName, catalog.tracks)
    const seen = new Set<string>()
    const pool: Track[] = []
    for (const track of known?.tracks ?? []) {
      const key = normalizeTitle(track.title) || track.id
      if (seen.has(key)) continue
      seen.add(key)
      pool.push(track)
    }
    return buildArtist(artistName, pool)
  }, [artistName, known, catalog])

 const allTracks = useMemo(() => {
    if (!profile) return []
    const list = [...profile.tracks]
    if (sort === 'alpha') return list.sort((a, b) => a.title.localeCompare(b.title, locale === 'ru' ? 'ru' : 'en'))
    if (sort === 'date') return list.sort((a, b) => releasedAt(b) - releasedAt(a))
    if (sort === 'plays') {
      return list.sort((a, b) => ((plays[b.id] ?? 0) - (plays[a.id] ?? 0)) || (b.monthlyListeners - a.monthlyListeners))
    }
    return list.sort((a, b) => (b.monthlyListeners - a.monthlyListeners) || (b.year - a.year))
  }, [profile, sort, plays, locale])

 // The filter is a view of the catalog, not a new queue: the row keeps the id it already had.
 const tracks = useMemo(
 () => (sourceOnly === 'all' ? allTracks : allTracks.filter((track) => track.source === sourceOnly)),
 [allTracks, sourceOnly],
 )
 const presentSources = useMemo(() => [...new Set(allTracks.map((track) => track.source))], [allTracks])

 // Every platform publishes a different thing: Yandex reports monthly listeners, Spotify and
 // SoundCloud report followers. The strip keeps those meanings apart and shows a dash when a
 // platform has not published anything rather than inventing a number for it.
 const audience = useMemo<Array<{ id: SourceId | 'leafy'; value?: number; unit: string; fictional?: boolean }>>(() => {
 const reported = new Map<SourceId, ArtistStat>()
 for (const stat of catalog?.stats ?? []) reported.set(stat.source, stat)
 const base = (catalog?.listeners ?? 0) > 0 ? catalog!.listeners! : (catalog?.followers ?? 0) > 0 ? catalog!.followers! : profile?.listeners ?? 0
 return [
 { id: 'yandex' as SourceId, value: reported.get('yandex')?.listeners, unit: t('artist.listeners') },
 { id: 'spotify' as SourceId, value: reported.get('spotify')?.followers, unit: t('artist.followers') },
 { id: 'soundcloud' as SourceId, value: reported.get('soundcloud')?.followers, unit: t('artist.followers') },
 { id: 'leafy' as const, value: leafyListeners(profile?.name ?? artistName ?? '', base), unit: t('artist.listeners'), fictional: true },
 ]
 }, [catalog, profile, artistName, t])

  if (!profile || profile.tracks.length === 0) {
    return (
      <div className="view">
        <section className="empty empty--soft">
          <div className="empty__mark"><IconMic size={38} strokeWidth={1.1} /></div>
          <h2 className="empty__title">{artistLoading ? t('artist.loading') : t('artists.emptyTitle')}</h2>
          {!artistLoading && (
            <button className="playbtn playbtn--wide" onClick={backFromArtist}>
              <span>{t('artist.back')}</span>
            </button>
          )}
        </section>
      </div>
    )
  }

  // Platform catalogues rarely publish listeners and never agree on them: show the artist-level
  // number when a platform gives one, otherwise followers, otherwise no number at all.
  const platforms = profile.platforms.length > 0 ? profile.platforms : known?.platforms ?? []
  const meta: string[] = []
  if ((catalog?.listeners ?? 0) > 0) meta.push(`${formatCount(catalog!.listeners!, locale)} ${t('artist.listeners')}`)
  else if ((catalog?.followers ?? 0) > 0) meta.push(`${formatCount(catalog!.followers!, locale)} ${t('artist.followers')}`)
  else if (catalog ? false : (known?.listeners ?? 0) > 0) meta.push(`${formatCount(known!.listeners, locale)} ${t('artist.listeners')}`)
  meta.push(`${profile.tracks.length} ${trackCount(t, locale, profile.tracks.length)}`)
  meta.push(`${profile.albums.length} ${albumCount(t, locale, profile.albums.length)}`)
  const avatar = catalog?.avatar ?? profile.tracks[0].artworkUrl
  const avatarTrack: Track = { ...profile.tracks[0], artworkUrl: avatar }
  const failed = artistFailed.map((id) => SOURCE_META[id as keyof typeof SOURCE_META]?.label).filter(Boolean)

  return (
    <div className="view artistview">
      <button className="pageback" onClick={backFromArtist}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </button>

      <header className="artisthead artisthead--compact">
        <Cover track={avatarTrack} size={104} radius={14} />
        <div className="artisthead__text">
          <h2 className="artisthead__name">{catalog?.name ?? profile.name}</h2>
          <p className="artisthead__meta">{meta.join(' · ')}</p>
          <div className="artiststats" aria-label={t('artist.audience')}>
            {audience.map((row) => {
              const known = row.id !== 'leafy' ? SOURCE_META[row.id] : null
              return (
                <div className={`artiststat${row.value ? '' : ' is-empty'}`} key={row.id}>
                  <span className="artiststat__dot" style={{ background: known ? known.color : 'var(--accent)' }} />
                  <span className="artiststat__label">{known ? known.label : 'Leafy'}</span>
                  <strong className="artiststat__value" title={row.fictional ? t('artist.fictional') : undefined}>
                    {row.fictional ? '≈' : ''}{row.value ? formatCount(row.value, locale) : '—'}
                  </strong>
                  <em className="artiststat__unit">{row.value ? row.unit : t('artist.noStats')}</em>
                </div>
              )
            })}
          </div>
          {catalog && catalog.sources.length > 0 ? (
            <p className="artisthead__sources">
              {t('artist.platforms')}: {catalog.sources.map((id) => SOURCE_META[id].label).join(' · ')}
            </p>
          ) : platforms.length > 0 ? (
            <div className="artisthead__platforms">
              {platforms.map(({ id, value }) => (
                <span key={id} className="tag tag--source" style={{ ['--tag-color' as string]: SOURCE_META[id].color }}>
                  {SOURCE_META[id].label} · {formatCount(value, locale)}
                </span>
              ))}
            </div>
          ) : null}
          {failed.length > 0 && catalog?.sources.length === 0 && (
            <p className="artisthead__sources">{failed.join(', ')}: {t('artist.sourceEmpty')}</p>
          )}
        </div>
        <div className="artisthead__actions">
          <FollowButton name={catalog?.name ?? profile.name} withLabel size={16} />
 <button className="playbtn playbtn--wide" onClick={() => playTrack(tracks[0], tracks)}>
 <IconPlay size={17} />
 <span>{t('discover.playAll')}</span>
 </button>
 <button
 className="ghostbtn"
 onClick={() => {
 const list = tracks.length > 0 ? tracks : profile.tracks
 // A new order every press, inside this page only: the queue keeps the artist.
 const shuffled = [...list].sort(() => Math.random() - 0.5)
 void playTrack(shuffled[0], shuffled, true)
 }}
 title={t('artist.shuffleQueue')}
 >
 <IconShuffle size={16} />
 <span>{t('artist.shuffleQueue')}</span>
 </button>
        </div>
      </header>

      {artistLoading && <p className="artistnote">{t('artist.loading')}</p>}

      <div className="artisttools">
        <div className="aseg" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'tracks'}
            className={`aseg__btn${tab === 'tracks' ? ' is-on' : ''}`}
            onClick={() => setTab('tracks')}
          >
            {t('artist.allTracks')}
            <em>{profile.tracks.length}</em>
          </button>
          <button
            role="tab"
            aria-selected={tab === 'albums'}
            className={`aseg__btn${tab === 'albums' ? ' is-on' : ''}`}
            onClick={() => setTab('albums')}
          >
            {t('artist.albums')}
            <em>{profile.albums.length}</em>
          </button>
        </div>
        {tab === 'tracks' && (
 <>
          <span className="afilter">
 <span className="afilter__label">{t('artist.sourceFilter')}</span>
 <select
 className="afilter__select"
 value={sourceOnly}
 onChange={(event) => {
 setSourceOnly(event.target.value as 'all' | SourceId)
 setShowAll(false)
 }}
 aria-label={t('artist.sourceFilter')}
 >
 <option value="all">{t('artist.sourceAll')}</option>
 {presentSources.map((id) => (
 <option key={id} value={id}>{SOURCE_META[id].label}</option>
 ))}
 </select>
 </span>
<span className="afilter">
            <span className="afilter__label">{t('artist.filter')}</span>
            <select
              className="afilter__select"
              value={sort}
              onChange={(event) => setSort(event.target.value as SortKey)}
              aria-label={t('artist.filter')}
            >
              <option value="popular">{t('artist.sortPopular')}</option>
              <option value="plays">{t('artist.sortPlays')}</option>
              <option value="alpha">{t('artist.sortAlpha')}</option>
              <option value="date">{t('artist.sortDate')}</option>
            </select>
          </span>
 </>
 )}
        <ArtScaleControl className="artisttools__size" />
      </div>

      {tab === 'tracks' ? (
        <section className="artistpanel">
          <div className="list list--dense">
            {(showAll ? tracks : tracks.slice(0, 50)).map((track, index) => (
              <TrackRow key={track.id} track={track} index={index} queue={tracks} dense showGenre={false} />
            ))}
          </div>
          {!showAll && tracks.length > 50 && (
            <button className="morebtn" onClick={() => setShowAll(true)}>
              <span>{t('artist.showAll', { count: tracks.length })}</span>
            </button>
          )}
        </section>
      ) : (
        <section className="artistpanel">
          {(showAllAlbums ? profile.albums : profile.albums.slice(0, 60)).map((album) => (
            <AlbumRow
              key={album.id}
              album={album}
              label={album.name}
              open={openAlbums[album.id] ?? false}
              onToggle={() => setOpenAlbums((prev) => ({ ...prev, [album.id]: !(prev[album.id] ?? false) }))}
            />
          ))}
          {!showAllAlbums && profile.albums.length > 60 && (
            <button className="morebtn" onClick={() => setShowAllAlbums(true)}>
              <span>{t('artist.showAll', { count: profile.albums.length })}</span>
            </button>
          )}
        </section>
      )}
    </div>
  )
}
