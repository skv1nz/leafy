import { useMemo } from 'react'
import { useStore } from '../state/store'
import { buildRecap } from '../lib/recap'
import { recapSeason } from '../lib/recapSeason'
import { formatCount } from '../lib/format'
import { IconRecap } from './Icons'

export function RecapSeasonCard() {
  const { t, locale, listenEvents, listenSeconds, trackById, setView } = useStore()
  const season = useMemo(() => {
    const seasonWindow = recapSeason()
    if (!seasonWindow.open) return null
    const recap = buildRecap(listenEvents, trackById, listenSeconds, seasonWindow.year)
    if (recap.plays <= 0 || recap.year !== seasonWindow.year) return null
    return { year: seasonWindow.year, recap }
  }, [listenEvents, trackById, listenSeconds])

  if (!season) return null

  return (
    <section className="recapstrip" aria-labelledby="recapstrip-title">
      <span className="recapstrip__year" aria-hidden="true">{season.year}</span>
      <div className="recapstrip__copy">
        <span className="recapstrip__kicker">{t('recap.season.kicker', { year: season.year })}</span>
        <h2 id="recapstrip-title">{t('recap.season.title')}</h2>
        <p>
          {t('recap.season.stats', {
            minutes: formatCount(season.recap.minutes, locale),
            plays: formatCount(season.recap.plays, locale),
            artists: formatCount(season.recap.uniqueArtists, locale),
          })}
        </p>
      </div>
      <button type="button" className="playbtn playbtn--wide recapstrip__go" onClick={() => setView('recap')}>
        <IconRecap size={17} />
        <span>{t('recap.season.open')}</span>
      </button>
    </section>
  )
}
