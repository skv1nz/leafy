import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { artistKey } from '../data/artists'
import { loadArtistCatalog, readCatalogCache, type ArtistCatalog } from '../data/artistCatalog'
import { releaseBuckets, formatReleaseDate, type ReleaseEntry } from '../data/releases'
import { TrackRow } from '../components/TrackRow'
import { IconSpark } from '../components/Icons'
import { artistCount, trackCount } from '../i18n'

function groupByDay(entries: ReleaseEntry[], locale: string): Array<[string, ReleaseEntry[]]> {
  const map = new Map<string, ReleaseEntry[]>()
  for (const entry of entries) {
    const label = formatReleaseDate(entry.date, locale)
    const bucket = map.get(label)
    if (bucket) bucket.push(entry)
    else map.set(label, [entry])
  }
  return [...map.entries()]
}

export function ReleasesView() {
  const { t, locale, followedArtists, knownTracks, credentials, setView } = useStore()
  const [remote, setRemote] = useState<Record<string, ArtistCatalog>>({})
  const [loading, setLoading] = useState(false)

  // Following an artist is a promise that their releases show up here. The catalogue cache from
  // the artist page may be empty (fresh install, expired TTL), so fetch what is missing instead of
  // showing an empty shelf to someone who clearly follows people.
  useEffect(() => {
    const cache = readCatalogCache()
    const missing = followedArtists.filter((name) => !cache[name.trim().toLowerCase()]?.tracks.length)
    if (missing.length === 0) {
        // A previous run may have set the flag and then found its artists cached: clearing it
        // here keeps the header from claiming the shelf is still updating.
        setLoading(false)
        return
    }
    let cancelled = false
    setLoading(true)
    // One artist at a time took a minute on a stalled platform. Three in flight overlap the
    // waits without firing ten parallel SoundCloud lookups at the API.
    void (async () => {
        const queue = missing.slice(0, 10)
        for (let index = 0; index < queue.length; index += 3) {
            if (cancelled) return
            const chunk = queue.slice(index, index + 3)
            const pulls = await Promise.all(chunk.map(async (name) => {
                try {
                    return await loadArtistCatalog(name, credentials)
                } catch {
                    // One platform failing must not empty the shelf.
                    return null
                }
            }))
            if (cancelled) return
            setRemote((prev) => {
                const next = { ...prev }
                for (const pull of pulls) if (pull) next[pull.key] = pull
                return next
            })
        }
    })().finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
}, [followedArtists, credentials])

  const { fresh, upcoming } = useMemo(() => {
    const keys = new Set(followedArtists.map(artistKey))
    const cache = readCatalogCache()
    const extra = followedArtists.flatMap((name) => {
      const key = name.trim().toLowerCase()
      return [...(cache[key]?.tracks ?? []), ...(remote[key]?.tracks ?? [])]
    })
    const seen = new Set<string>()
    const pool = [...knownTracks, ...extra].filter((track) => {
      if (!keys.has(artistKey(track.artist))) return false
      if (seen.has(track.id)) return false
      seen.add(track.id)
      return true
    })
    return releaseBuckets(pool)
  }, [followedArtists, knownTracks, remote])

  const all = useMemo(() => [...fresh, ...upcoming], [fresh, upcoming])

  if (followedArtists.length === 0) {
    return (
      <div className="view">
        <header className="pagehead">
          <div className="pagehead__art">
            <span className="pagehead__mark"><IconSpark size={30} strokeWidth={1.2} /></span>
          </div>
          <div className="pagehead__text">
            <h2 className="pagehead__title">{t('releases.title')}</h2>
            <p className="pagehead__meta">{t('releases.freshHint')}</p>
          </div>
        </header>
        <section className="empty empty--soft">
          <div className="empty__mark"><IconSpark size={38} strokeWidth={1.1} /></div>
          <h2 className="empty__title">{t('releases.emptyTitle')}</h2>
          <p className="empty__text">{t('releases.empty')}</p>
          <button className="playbtn playbtn--wide" onClick={() => setView('artists')}>
            <span>{t('releases.cta')}</span>
          </button>
        </section>
      </div>
    )
  }

  return (
    <div className="view">
      <header className="pagehead">
        <div className="pagehead__art">
          <span className="pagehead__mark"><IconSpark size={30} strokeWidth={1.2} /></span>
        </div>
        <div className="pagehead__text">
          <h2 className="pagehead__title">{t('releases.title')}</h2>
          <p className="pagehead__meta">
            {fresh.length} {trackCount(t, locale, fresh.length)} {t('releases.last30')} ·{' '}
            {upcoming.length} {t('releases.upcoming')} · {followedArtists.length}{' '}
            {artistCount(t, locale, followedArtists.length)}
            {loading && ` · ${t('releases.loading')}`}
          </p>
        </div>
      </header>

      <section className="relsection">
        <header className="relsection__head">
          <h3 className="h2">{t('releases.fresh')}</h3>
          <p className="relsection__hint">{t('releases.freshHint')}</p>
        </header>
        {fresh.length === 0 ? (
          <p className="relsection__empty">{loading ? t('releases.loading') : t('releases.freshEmpty')}</p>
        ) : (
          groupByDay(fresh, locale).map(([label, entries]) => (
            <div className="dropgroup" key={label}>
              <header className="dropgroup__head">
                <span className="dropgroup__year">{label}</span>
                <span className="dropgroup__count">{entries.length} {trackCount(t, locale, entries.length)}</span>
              </header>
              <div className="list">
                {entries.map((entry, index) => (
                  <TrackRow key={entry.track.id} track={entry.track} index={index} queue={all.map((item) => item.track)} />
                ))}
              </div>
            </div>
          ))
        )}
      </section>

      <section className="relsection">
        <header className="relsection__head">
          <h3 className="h2">{t('releases.upcoming')}</h3>
          <p className="relsection__hint">{t('releases.upcomingHint')}</p>
        </header>
        {upcoming.length === 0 ? (
          <p className="relsection__empty">{loading ? t('releases.loading') : t('releases.upcomingEmpty')}</p>
        ) : (
          groupByDay(upcoming, locale).map(([label, entries]) => (
            <div className="dropgroup" key={label}>
              <header className="dropgroup__head">
                <span className="dropgroup__year">{label}</span>
                <span className="dropgroup__count">{entries.length} {trackCount(t, locale, entries.length)}</span>
              </header>
              <div className="list">
                {entries.map((entry, index) => (
                  <TrackRow key={entry.track.id} track={entry.track} index={index} queue={all.map((item) => item.track)} />
                ))}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  )
}