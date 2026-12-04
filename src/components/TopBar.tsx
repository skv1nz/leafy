import { useStore } from '../state/store'
import { IconBack, IconForward, IconSearch } from './Icons'

import type { View } from '../state/store'

const TITLES: Record<View, 'discover.waveTitle' | 'nav.search' | 'nav.library' | 'nav.playlists' | 'nav.artists'
 | 'nav.drops' | 'nav.stats' | 'nav.recap' | 'nav.equalizer' | 'nav.settings' | 'account.title' | 'transfer.title'> = {
 discover: 'discover.waveTitle',
 search: 'nav.search',
 library: 'nav.library',
 playlists: 'nav.playlists',
 playlist: 'nav.playlists',
 artists: 'nav.artists',
 artist: 'nav.artists',
 releases: 'nav.drops',
 stats: 'nav.stats',
 recap: 'nav.recap',
 equalizer: 'nav.equalizer',
 settings: 'nav.settings',
 account: 'account.title',
 transfer: 'transfer.title',
}

export function TopBar() {
 const {
 view, setView, t, locale, requestSearch, setLocale, query, setQuery, artistName, playlistId, playlists,
 canGoBack, canGoForward, goBack, goForward,
 } = useStore()
 const heading = view === 'artist'
 ? artistName ?? t('nav.artists')
 : view === 'playlist'
 ? playlists.find((item) => item.id === playlistId)?.name ?? t('nav.playlists')
 : t(TITLES[view])

 return (
 <header className="topbar">
 <div className="topbar__nav" role="group" aria-label={t('nav.pages')}>
 <button
 className="navbtn"
 onClick={goBack}
 disabled={!canGoBack}
 title={t('nav.backPage')}
 aria-label={t('nav.backPage')}
 >
 <IconBack />
 </button>
 <button
 className="navbtn"
 onClick={goForward}
 disabled={!canGoForward}
 title={t('nav.forwardPage')}
 aria-label={t('nav.forwardPage')}
 >
 <IconForward />
 </button>
 </div>

 <div className="topbar__title">
 <span className="topbar__eyebrow">Leefy</span>
 <h1>{heading}</h1>
 </div>

 <form
 className="searchbox"
 role="search"
 onSubmit={(event) => {
 event.preventDefault()
 setView('search')
        requestSearch()
 }}
 >
 <IconSearch size={18} />
 <input
 value={query}
 onChange={(event) => setQuery(event.target.value)}
 onKeyDown={(event) => {
 if (event.key === 'Escape') {
 event.preventDefault()
 if (query) setQuery('')
 else event.currentTarget.blur()
 }
 }}
 placeholder={t('search.placeholder')}
 aria-label={t('search.placeholder')}
 spellCheck={false}
 enterKeyHint="search"
 />
 <kbd>/</kbd>
 </form>

 <div className="langswitch" role="group" aria-label={t('settings.language')}>
 <button className={locale === 'ru' ? 'is-active' : ''} onClick={() => setLocale('ru')} aria-pressed={locale === 'ru'}>RU</button>
 <button className={locale === 'en' ? 'is-active' : ''} onClick={() => setLocale('en')} aria-pressed={locale === 'en'}>EN</button>
 </div>
 </header>
 )
}
