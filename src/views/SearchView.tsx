import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useStore, type SourceStatusMap } from '../state/store'
import { CATALOG } from '../data/catalog'
import { GENRES, GENRE_LABELS, type GenreKey } from '../data/genres'
import { SOURCE_META, type SourceId, type Track } from '../data/types'
import { searchTracks } from '../lib/search'
import { prefetchMedia } from '../lib/media'
import { clearSearchSnapshot, readSearchSnapshot, writeSearchSnapshot, type SearchSnapshot } from '../lib/searchSession'
import { ADAPTERS, ALL_SOURCE_IDS, dedupeTracks, moreSources, searchSources } from '../sources'
import { getSoundcloudClientId, resolveSoundcloudStream } from '../sources/soundcloud'
import { TrackRow } from '../components/TrackRow'
import { IconSearch } from '../components/Icons'
import { SourceStatusPill } from '../components/SourceStatusPill'

type FieldFilter = 'all' | 'title' | 'artist'

const FIELD_CHIPS: Array<{ id: FieldFilter; label: 'search.fieldAll' | 'search.byTitle' | 'search.byArtist' }> = [
 { id: 'all', label: 'search.fieldAll' },
 { id: 'title', label: 'search.byTitle' },
 { id: 'artist', label: 'search.byArtist' },
]

/** Diacritics and punctuation should not stop a title or artist match. */
function loose(value: string): string {
 return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function matchesField(track: Track, field: FieldFilter, query: string): boolean {
 if (field === 'all') return true
 const words = loose(query).split(' ').filter(Boolean)
 if (words.length === 0) return true
 const haystack = loose(field === 'title' ? track.title : track.artist)
 return words.every((word) => haystack.includes(word))
}

const hasMoreFor = (cursors: Record<string, string | number>) => Object.keys(cursors).length > 0

export function SearchView() {
 // One synchronous read feeds every initial value: after a restart the page opens on the same
 // query, source, filters and scroll position instead of an empty search screen.
 const saved = useRef(readSearchSnapshot()).current
 const submitted = useRef(saved?.query ?? '')
 const snapshot = useRef<SearchSnapshot | null>(saved ?? null)
 const scrollAt = useRef(saved?.scroll ?? 0)
 const [genreFilter, setGenreFilter] = useState<GenreKey | null>(() => (saved?.genre && saved.genre in GENRE_LABELS ? saved.genre as GenreKey : null))
 const [fieldFilter, setFieldFilter] = useState<FieldFilter>(saved?.field ?? 'all')
 const { t, locale, query, setQuery, setSourceStatus, sourceStatus, credentials, searchSources: loadFrom, setSearchSources, searchNonce } = useStore()
  const enabled = useMemo<SourceId[]>(() => loadFrom.filter((id) => id === 'soundcloud' || id === 'youtube'), [loadFrom])
 const [everywhere, setEverywhere] = useState(false)
 const setView = useStore().setView
  const [external, setExternal] = useState<Track[]>(() => (saved?.query === query ? saved.results : []))
  const [cursors, setCursors] = useState<Record<string, string | number>>(() => (saved?.query === query ? saved.cursors : {}))
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [errors, setErrors] = useState<Array<{ source: string; message: string }>>(() => (saved?.query === query ? saved.errors : []))
  const [searched, setSearched] = useState(() => Boolean(saved && saved.query === query && saved.results.length > 0))
 const [officialOnly, setOfficialOnly] = useState(saved?.officialOnly === true)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const loadingRef = useRef(false)
 // Results from an older query must never land on top of the current one: a slow lookup
 // from the previous search used to overwrite the list the user was already looking at.
 const searchSeq = useRef(0)
 // The first query effect fires on mount and would wipe the very snapshot that was just
 // restored, so the mount pass is skipped: only a later query edit resets the page.
 const firstQueryPass = useRef(true)

  // Filtering the local catalogue is the only work a keystroke triggers. It runs against the
  // deferred copy of the query, so the caret keeps moving at typing speed even when the list has to
  // re-rank thousands of rows, and the results settle a frame later.
  const deferredQuery = useDeferredValue(query)
  const local = useMemo(() => {
    const base = deferredQuery.trim() ? searchTracks(CATALOG, deferredQuery) : CATALOG
    const filtered = genreFilter ? base.filter((track) => track.genre === genreFilter) : base
    return filtered.slice(0, 40)
  }, [deferredQuery, genreFilter])

  useEffect(() => {
 if (firstQueryPass.current) {
 firstQueryPass.current = false
 return
 }
  searchSeq.current += 1
  // Invalidate any running lookup. Its finally block is seq-guarded and must not leave the new
  // query stuck behind a spinner that nobody will ever clear.
  setExternal([])
  setCursors({})
  setSearched(false)
  setErrors([])
  setBusy(false)
  setLoadingMore(false)
  loadingRef.current = false
 scrollAt.current = 0
 const scroller = document.querySelector<HTMLElement>('.stage__scroll')
 if (scroller) scroller.scrollTop = 0
 if (!query.trim()) { snapshot.current = null; clearSearchSnapshot() }
}, [query])

  const runExternal = useCallback(async (everywhere = false) => {
    if (!query.trim()) return
const ids: SourceId[] = everywhere ? ALL_SOURCE_IDS : enabled.length > 0 ? enabled : ['soundcloud']
 const seq = ++searchSeq.current
 setBusy(true)
 setErrors([])
 setCursors({})
 try {
 const result = await searchSources(query, credentials, ids)
 if (seq !== searchSeq.current) return
 setExternal(result.tracks)
 setCursors(result.cursors ?? {})
 setErrors(result.errors)
 submitted.current = query
 for (const [source, status] of Object.entries(result.status)) {
 setSourceStatus(source as keyof SourceStatusMap, status === 'ok' ? 'ok' : status === 'fail' ? 'fail' : 'idle')
 }
 setSearched(true)
 } catch (error) {
 if (seq !== searchSeq.current) return
 setErrors([{ source: 'поиск', message: error instanceof Error ? error.message : String(error) }])
 setSearched(true)
 } finally {
 // A lookup for an older query must not clear the spinner of the current one.
 if (seq === searchSeq.current) setBusy(false)
 }
  }, [query, enabled, credentials, setSourceStatus])

  // Enter in the top bar and the "all sources" chip both end in this lookup. The store bumps
  // the nonce; comparing it to the last one seen keeps a keystroke from re-running the search.
  const seenNonce = useRef(0)
  useEffect(() => {
    if (searchNonce === 0 || searchNonce === seenNonce.current) return
    seenNonce.current = searchNonce
    void runExternal(false)
  }, [searchNonce, runExternal])

  const loadMore = useCallback(async () => {
    if (loadingRef.current) return
    if (!searched || busy || !hasMoreFor(cursors) || !query.trim()) return
    loadingRef.current = true
    setLoadingMore(true)
 const seq = searchSeq.current
    try {
      const result = await moreSources(query, credentials, cursors)
 if (seq !== searchSeq.current) return
      if (result.tracks.length > 0) {
      // The next page arrives as a separate source response, so its own dedupe cannot see the rows
      // already on screen. Merge through the cross-source helper or a re-upload reappears below its twin.
      setExternal((prev) => dedupeTracks([...prev, ...result.tracks]))
      }
      setCursors(result.tracks.length > 0 ? result.cursors : {})
      if (result.errors.length > 0) setErrors((prev) => [...prev, ...result.errors])
    } finally {
      loadingRef.current = false
      if (seq === searchSeq.current) setLoadingMore(false)
    }
  }, [searched, busy, cursors, query, credentials])

  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !hasMoreFor(cursors)) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    }, { rootMargin: '240px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [cursors, loadMore])

    const visibleExternal = useMemo(() => {
 const official = officialOnly ? external.filter((track) => track.source !== 'soundcloud' || track.official !== false) : external
 return fieldFilter === 'all' ? official : official.filter((track) => matchesField(track, fieldFilter, query))
 }, [external, officialOnly, fieldFilter, query])
 const more = hasMoreFor(cursors)

// Touch screens have no hover, and a first tap used to pay for the whole SoundCloud manifest.
// Resolve the first visible upload once the results land so its playlist is already in the proxy.
useEffect(() => {
 const first = visibleExternal.find((track) => track.source === 'soundcloud' && /^sc-/.test(track.id))
 if (!first) return
 let cancelled = false
 void (async () => {
 const clientId = credentials.soundcloud.trim() || await getSoundcloudClientId()
 if (!clientId || cancelled) return
 const stream = await resolveSoundcloudStream(first.id.replace(/^sc-/, ''), clientId)
 if (!cancelled && stream) prefetchMedia(stream.url)
 })().catch(() => undefined)
 return () => { cancelled = true }
}, [visibleExternal, credentials.soundcloud])

// Save the submitted page, not the draft: typing a new query must not pair its text with the
// old list. Module-level validation catches corrupt storage on the next launch.
useEffect(() => {
 if (!searched || external.length === 0 || submitted.current !== query) return
 const next: SearchSnapshot = { query, results: external, cursors, errors, genre: genreFilter, field: fieldFilter, officialOnly, scroll: scrollAt.current }
 snapshot.current = next
 writeSearchSnapshot(next)
}, [query, external, cursors, errors, genreFilter, fieldFilter, officialOnly, searched])

// The scroll container belongs to the stage, so its position survives only through the snapshot.
useEffect(() => {
 const node = document.querySelector<HTMLElement>('.stage__scroll')
 if (!node) return
 const onScroll = () => {
 scrollAt.current = node.scrollTop
 if (snapshot.current && submitted.current === query) writeSearchSnapshot({ ...snapshot.current, scroll: node.scrollTop })
 }
 node.addEventListener('scroll', onScroll, { passive: true })
 if (scrollAt.current > 0) window.requestAnimationFrame(() => { node.scrollTop = scrollAt.current })
 return () => node.removeEventListener('scroll', onScroll)
}, [query])

  return (
    <div className="view view--search">
      <form
        className="searchhero"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          if (!query.trim() || busy) return
          void runExternal(everywhere)
        }}
      >
        <IconSearch size={26} />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          spellCheck={false}
          enterKeyHint="search"
        />
        <button className="searchhero__go" type="submit" disabled={!query.trim() || busy}>
          {busy ? <span className="spinner" /> : t('search.go')}
        </button>
        <span className="searchhero__hint">{t('search.hint')}</span>
      </form>


<div className="filters filters--field">
<span className="filters__label">{t('search.field')}</span>
{FIELD_CHIPS.map((chip) => (
<button
key={chip.id}
className={`chip chip--sm${fieldFilter === chip.id ? ' is-active' : ''}`}
onClick={() => setFieldFilter(chip.id)}
aria-pressed={fieldFilter === chip.id}
disabled={!query.trim()}
 >
{t(chip.label)}
</button>
))}
</div>
      <div className="filters">
        <span className="filters__label">{t('common.genre')}</span>
        <button className={`chip chip--sm${genreFilter === null ? ' is-active' : ''}`} onClick={() => setGenreFilter(null)}>{t('common.all')}</button>
 <button
 className={`chip chip--sm${officialOnly ? ' is-active' : ''}`}
 onClick={() => setOfficialOnly(!officialOnly)}
 aria-pressed={officialOnly}
 title={t('search.officialHint')}
 >
 {t('search.officialOnly')}
 </button>
        {GENRES.map((key) => (
          <button
            key={key}
            className={`chip chip--sm${genreFilter === key ? ' is-active' : ''}`}
            onClick={() => setGenreFilter(genreFilter === key ? null : key)}
          >
            {GENRE_LABELS[key][locale]}
          </button>
        ))}
      </div>

      {local.length > 0 && (
        <section className="results">
          <header className="shelf__head">
            <h2 className="h2">{t('search.local')}</h2>
            <span className="count">{local.length}</span>
          </header>
          <div className="list">
            {local.map((track, index) => (
              <TrackRow key={track.id} track={track} index={index} queue={local} />
            ))}
          </div>
        </section>
      )}

      {local.length === 0 && query.trim() !== '' && !searched && (
        <p className="note note--wide">{t('search.empty')}</p>
      )}

      <section className="sourcesearch">
        <header className="shelf__head">
          <div>
            <h2 className="h2">{t('search.external')}</h2>
            <p className="shelf__sub">{t('search.externalHint')}</p>
          </div>
          
        </header>

        <div className="sourcegrid">
 <button
 className={`sourcechip sourcechip--all${everywhere ? ' is-active' : ''}`}
 onClick={() => void runExternal(!everywhere)}
 aria-pressed={everywhere}
 disabled={busy || !query.trim()}
 >
 <span className="sourcechip__dot" style={{ background: 'linear-gradient(135deg, #ff7043, #ff4d4d)' }} />
 <span className="sourcechip__name">{t('search.allChip')}</span>
 <span className="sourcechip__hint">{t('search.allSourcesHint')}</span>
 </button>
        {(['soundcloud', 'youtube'] as SourceId[]).map((id) => {
          const adapter = ADAPTERS.find((item) => item.id === id)
          if (!adapter) return null
          const active = enabled.includes(id)
          return (
            <button
              key={id}
              className={`sourcechip${active ? ' is-active' : ''}`}
              onClick={() => setSearchSources(active ? loadFrom.filter((item) => item !== id) : [...loadFrom, id])}
              aria-pressed={active}
              disabled={busy}
            >
              <span className="sourcechip__dot" style={{ background: adapter.color }} />
              <span className="sourcechip__name">{adapter.label}</span>
              <SourceStatusPill status={sourceStatus[adapter.id as keyof SourceStatusMap]} />
            </button>
          )
        })}
        {[...enabled, ...(everywhere ? ALL_SOURCE_IDS.filter((id) => !enabled.includes(id)) : [])]
          .filter((id) => id !== 'soundcloud' && id !== 'youtube')
          .map((id) => {
            const adapter = ADAPTERS.find((item) => item.id === id)
            if (!adapter) return null
            return (
              <span key={id} className="sourcechip sourcechip--locked is-active">
                <span className="sourcechip__dot" style={{ background: adapter.color }} />
                <span className="sourcechip__name">{adapter.label}</span>
                <SourceStatusPill status={sourceStatus[adapter.id as keyof SourceStatusMap]} />
              </span>
            )
          })}
</div>
 {loadFrom.length > 0 && (
 <p className="sourcesearch__picked">
 {t('search.loadedFrom')}: {loadFrom.map((id) => SOURCE_META[id]?.label ?? id).join(' · ')}
 {' '}
 <button className="linkbtn" onClick={() => setView('settings')}>{t('search.changeSources')}</button>
 </p>
 )}
 {loadFrom.length === 0 && <p className="settings__warn">{t('settings.loadSourcesEmpty')}</p>}

        {errors.length > 0 && (
          <ul className="errors">
            {errors.map((error) => (
              <li key={error.source}>
                <strong>{error.source}</strong> — {error.message}
                <span className="errors__hint">{t('search.errorHint')}</span>
              </li>
            ))}
          </ul>
        )}

        {external.length > 0 && (
          <>
            <div className="externalmeta">
              <span className="count">{t('search.found')}: {visibleExternal.length}</span>
            </div>
            <div className="list list--external">
              {visibleExternal.map((track, index) => (
                <TrackRow key={track.id} track={track} index={index} queue={visibleExternal} />
              ))}
            </div>
          </>
        )}

        <div ref={sentinelRef} className="loadmore" data-visible={more || loadingMore}>
          {more ? (
            <button className="loadmore__btn" onClick={() => void loadMore()} disabled={loadingMore || busy}>
              {loadingMore ? <span className="spinner spinner--dark" /> : <span className="loadmore__plus">+</span>}
              <span>{loadingMore ? t('search.loadingMore') : t('search.more')}</span>
            </button>
          ) : searched && external.length > 0 ? (
            <p className="loadmore__end">{t('search.exhausted')}</p>
          ) : null}
          {more && <p className="loadmore__hint">{t('search.moreHint')}</p>}
        </div>

 {searched && external.length > 0 && visibleExternal.length === 0 && errors.length === 0 && (
 <p className="note">{t('search.fieldEmpty')}</p>
 )}
        {searched && external.length === 0 && errors.length === 0 && (
          <p className="note">{t('search.empty')}</p>
        )}
      </section>
    </div>
  )
}
