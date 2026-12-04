import { useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META, type SourceId } from '../data/types'
import { buildRecap, type RecapPersonality } from '../lib/recap'
import { formatCount, formatSpan } from '../lib/format'
import { Cover } from '../components/Cover'
import { IconPlay, IconRecap } from '../components/Icons'
import type { TranslationKey } from '../i18n'

const PERSONALITIES: Record<RecapPersonality, { title: TranslationKey; text: TranslationKey }> = {
  night: { title: 'recap.personality.night.title', text: 'recap.personality.night.text' },
  explorer: { title: 'recap.personality.explorer.title', text: 'recap.personality.explorer.text' },
  devoted: { title: 'recap.personality.devoted.title', text: 'recap.personality.devoted.text' },
  omnivore: { title: 'recap.personality.omnivore.title', text: 'recap.personality.omnivore.text' },
  steady: { title: 'recap.personality.steady.title', text: 'recap.personality.steady.text' },
  quiet: { title: 'recap.personality.quiet.title', text: 'recap.personality.quiet.text' },
}

export function RecapView() {
  const {
    t, locale, listenEvents, listenSeconds, trackById, playTrack, setView, openArtist,
  } = useStore()
  const [pickedYear, setPickedYear] = useState<number | null>(null)
  const recap = useMemo(
    () => buildRecap(listenEvents, trackById, listenSeconds, pickedYear ?? undefined),
    [listenEvents, trackById, listenSeconds, pickedYear],
  )
  const monthNames = useMemo(
    () => Array.from({ length: 12 }, (_, month) => new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', { month: 'short' }).format(new Date(recap.year, month, 1))),
    [locale, recap.year],
  )
  // Two platforms can hand back the same recording under different ids. A Wrapped list should
  // name it once, with the plays combined, instead of showing the same row twice.
  const displayTracks = useMemo(() => {
    const merged = new Map<string, typeof recap.topTracks[number]>()
    for (const item of recap.topTracks) {
      const key = `${item.track.title.trim().toLowerCase()}|${(item.track.mainArtist || item.track.artist).trim().toLowerCase()}`
      const existing = merged.get(key)
      if (existing) {
        existing.plays += item.plays
        existing.seconds += item.seconds
      } else {
        merged.set(key, { ...item })
      }
    }
    return [...merged.values()].sort((a, b) => b.plays - a.plays || b.seconds - a.seconds).slice(0, 5)
  }, [recap.topTracks])

  if (recap.plays === 0) {
    return (
      <div className="view view--recap">
        <section className="recap-empty">
          <span className="recap-empty__mark"><IconRecap size={42} strokeWidth={1.1} /></span>
          <span className="recap-empty__year">{recap.year}</span>
          <h1>{t('recap.emptyTitle')}</h1>
          <p>{t('recap.empty')}</p>
          <button className="playbtn playbtn--wide" onClick={() => setView('discover')}>
            <IconPlay size={17} />
            <span>{t('recap.listen')}</span>
          </button>
          <small>{t('recap.private')}</small>
        </section>
      </div>
    )
  }

  const personality = PERSONALITIES[recap.personality]
  const top = displayTracks[0] ?? recap.favoriteTrack
  const monthMax = Math.max(1, ...recap.months)
  const artistMax = Math.max(1, ...recap.topArtists.map((artist) => artist.plays))
  const genreMax = Math.max(1, ...recap.genres.map((genre) => genre.plays))
  const hourMax = Math.max(1, ...recap.hours)
  const topSource = recap.topSource ? SOURCE_META[recap.topSource as SourceId] : null
  const genreLabel = (genre: string) => {
    const key = genre.trim().toLowerCase()
    if (key in GENRE_LABELS) return GENRE_LABELS[key as GenreKey][locale]
    return genre ? genre.charAt(0).toUpperCase() + genre.slice(1) : '—'
  }
  const topGenreLabel = genreLabel(recap.topGenre)
  const previousDelta = recap.seconds - recap.previousSeconds

  return (
    <div className="view view--recap">
      <header className="recap-hero">
        <div className="recap-hero__top">
          <span className="recap-hero__eyebrow">{t('recap.eyebrow')}</span>
          {recap.availableYears.length > 1 && (
            <div className="recap-years">
              {recap.availableYears.slice(0, 4).map((year) => (
                <button key={year} className={year === recap.year ? 'is-active' : ''} onClick={() => setPickedYear(year)}>{year}</button>
              ))}
            </div>
          )}
        </div>
        <h1 className="recap-hero__year">{recap.year}</h1>
        <p className="recap-hero__lead">{t('recap.lead')}</p>
        <div className="recap-hero__numbers">
          <div><strong>{formatCount(recap.minutes, locale)}</strong><span>{t('recap.minutes')}</span></div>
          <div><strong>{formatCount(recap.plays, locale)}</strong><span>{t('recap.plays')}</span></div>
          <div><strong>{formatCount(recap.uniqueArtists, locale)}</strong><span>{t('recap.artists')}</span></div>
        </div>
        {top && (
          <div className="recap-hero__feature">
            <Cover track={top.track} size={154} radius={18} />
            <div>
              <span>{t('recap.favorite')}</span>
              <b>{top.track.title}</b>
              <em>{top.track.artist}</em>
            </div>
          </div>
        )}
        <div className="recap-hero__actions">
          <button className="textbtn recap-hero__back" onClick={() => setView('discover')}>{t('recap.backHome')}</button>
          <span className="recap-hero__private">{t('recap.private')}</span>
        </div>
        {recap.previousSeconds > 0 && previousDelta !== 0 && (
          <p className="recap-hero__delta">
            {t('recap.earlier', { time: formatSpan(recap.previousSeconds, locale) })}
            <b className={previousDelta >= 0 ? 'is-up' : 'is-down'}>
              {previousDelta >= 0
                ? t('recap.deltaUp', { value: formatSpan(Math.abs(previousDelta), locale) })
                : t('recap.deltaDown', { value: formatSpan(Math.abs(previousDelta), locale) })}
            </b>
          </p>
        )}
      </header>

      <div className="recap-statgrid">
        <article><span>{t('recap.tracks')}</span><strong>{formatCount(recap.uniqueTracks, locale)}</strong></article>
        <article><span>{t('recap.artists')}</span><strong>{formatCount(recap.uniqueArtists, locale)}</strong></article>
        <article><span>{t('recap.days')}</span><strong>{recap.listenDays || '—'}</strong></article>
        <article><span>{t('recap.newTracks')}</span><strong>{recap.newTracks > 0 ? formatCount(recap.newTracks, locale) : recap.listenDays > 0 ? '0' : '—'}</strong></article>
      </div>

      <div className="recap-grid">
        <section className="recap-card recap-card--tracks">
          <header><h2>{t('recap.topTracks')}</h2><span>{t('recap.favorite')}</span></header>
          <ol className="recap-tracks">
            {displayTracks.map((item, index) => (
              <li key={item.track.id}>
                <span className="recap-tracks__rank">{String(index + 1).padStart(2, '0')}</span>
                <button className="recap-tracks__cover" onClick={() => playTrack(item.track)} aria-label={t('player.play')}>
                  <Cover track={item.track} size={52} radius={10} />
                </button>
                <button className="recap-tracks__meta" onClick={() => playTrack(item.track)}>
                  <b>{item.track.title}</b>
                  <span>{item.track.artist}</span>
                </button>
                <span className="recap-tracks__plays">{t('recap.playsCount', { count: formatCount(item.plays, locale) })}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="recap-card recap-card--artists">
          <header><h2>{t('recap.topArtists')}</h2><span>{formatCount(recap.plays, locale)} {t('recap.plays')}</span></header>
          <ol className="recap-artists">
            {recap.topArtists.slice(0, 5).map((artist, index) => (
              <li key={artist.name}>
                <button onClick={() => openArtist(artist.name)}>
                  <span className="recap-artists__rank">{index + 1}</span>
                  <b>{artist.name}</b>
                  <em>{formatCount(artist.plays, locale)}</em>
                </button>
                <i style={{ width: `${Math.max(6, (artist.plays / artistMax) * 100)}%` }} />
              </li>
            ))}
          </ol>
        </section>

        <section className="recap-card recap-card--character">
          <span className="recap-card__kicker">{t('recap.personality')}</span>
          <h2>{t(personality.title)}</h2>
          <p>{t(personality.text)}</p>
          <div className="recap-character__facts">
            <span><b>{topGenreLabel}</b>{t('recap.topGenre')}</span>
            <span><b>{topSource ? topSource.label : '—'}</b>{t('recap.source')}</span>
          </div>
        </section>

        <section className="recap-card recap-card--genres">
          <header><h2>{t('recap.genres')}</h2><span>{recap.uniqueGenres}</span></header>
          <div className="recap-genres">
            {recap.genres.map((genre, index) => (
              <div className="recap-genre" key={genre.genre}>
                <span>{index + 1}</span>
                <div>
                  <b>{genreLabel(genre.genre)}</b>
                  <i style={{ width: `${Math.max(5, (genre.plays / genreMax) * 100)}%` }} />
                </div>
                <em>{t('recap.ofPlays', { share: Math.round((genre.plays / Math.max(1, recap.plays)) * 100) })}</em>
              </div>
            ))}
          </div>
        </section>

        <section className="recap-card recap-card--timeline">
          <header><h2>{t('recap.byMonth')}</h2><span>{recap.months.some(Boolean) ? monthNames[recap.peakMonth] : '—'}</span></header>
          {recap.months.every((value) => value === 0) ? (
            <p className="recap-card__empty">{t('recap.noTimeline')}</p>
          ) : (
            <div className="recap-months">
              {recap.months.map((value, month) => (
                <div className={'recap-month' + (value === monthMax ? ' is-peak' : '')} key={month}>
                  <span>{value || ''}</span>
                  <i style={{ height: value === 0 ? '0%' : `${Math.max(3, (value / monthMax) * 100)}%` }} />
                  <em>{monthNames[month]}</em>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="recap-card recap-card--hours">
          <header><h2>{t('recap.byHour')}</h2><span>{recap.hours[recap.peakHour] ? `${String(recap.peakHour).padStart(2, '0')}:00` : '—'}</span></header>
          <div className="recap-hours">
            {recap.hours.map((value, hour) => (
              <div key={hour} className={value === hourMax ? 'is-peak' : ''}>
                <i style={{ height: value === 0 ? '0%' : `${Math.max(3, (value / hourMax) * 100)}%` }} />
                {hour % 6 === 0 && <em>{String(hour).padStart(2, '0')}</em>}
              </div>
            ))}
          </div>
          {recap.hours.every((value) => value === 0) && <p className="recap-card__empty">{t('recap.noTimeline')}</p>}
        </section>

        <section className="recap-card recap-card--facts">
          <header><h2>{t('recap.statsTitle')}</h2></header>
          <dl>
            <div><dt>{t('recap.night')}</dt><dd>{Math.round(recap.nightShare * 100)}%</dd></div>
            <div><dt>{t('recap.streak')}</dt><dd>{recap.longestStreak > 0 ? t('recap.streakValue', { count: recap.longestStreak }) : '—'}</dd></div>
            <div><dt>{t('recap.peakMonth')}</dt><dd>{recap.months.some(Boolean) ? monthNames[recap.peakMonth] : '—'}</dd></div>
            <div><dt>{t('recap.topGenre')}</dt><dd>{topGenreLabel}</dd></div>
          </dl>
        </section>
      </div>

      <footer className="recap-foot">
        <span>{t('recap.allTimeNote')}</span>
        <button className="textbtn" onClick={() => setView('stats')}>{t('nav.stats')} →</button>
      </footer>


    </div>
  )
}
