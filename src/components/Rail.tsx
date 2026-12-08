import { useEffect, useMemo, useRef } from 'react'
import { useStore, type View } from '../state/store'
import { buildArtist } from '../data/artists'
import { useAccount } from '../lib/account'
import {
  IconDiscover, IconLibrary, IconMic, IconPlaylist, IconSearch, IconSettings, IconSliders, IconSpark, IconStats,
} from './Icons'

type Item = {
  id: View
  label: 'nav.discover' | 'nav.search' | 'nav.library' | 'nav.playlists' | 'nav.artists' | 'nav.drops'
    | 'nav.stats' | 'nav.equalizer' | 'nav.settings'
  Icon: typeof IconDiscover
}

const ITEMS: Item[] = [
  { id: 'discover', label: 'nav.discover', Icon: IconDiscover },
  { id: 'search', label: 'nav.search', Icon: IconSearch },
  { id: 'library', label: 'nav.library', Icon: IconLibrary },
  { id: 'playlists', label: 'nav.playlists', Icon: IconPlaylist },
  { id: 'artists', label: 'nav.artists', Icon: IconMic },
  { id: 'releases', label: 'nav.drops', Icon: IconSpark },
  { id: 'stats', label: 'nav.stats', Icon: IconStats },
  { id: 'equalizer', label: 'nav.equalizer', Icon: IconSliders },
  { id: 'settings', label: 'nav.settings', Icon: IconSettings },
]

export function Rail() {
  const { view, setView, t, liked, knownTracks, followedArtists, playlists, railCollapsed, toggleRail } = useStore()
  const { account, signedIn } = useAccount()
  // A detail page keeps its section lit, so the rail never looks like nothing is selected.
  const active: View = view === 'playlist' ? 'playlists' : view === 'artist' ? 'artists' : view === 'transfer' ? 'account' : view
  const accountInitial = (account?.nickname.trim()[0] ?? '').toUpperCase()
  const navRef = useRef<HTMLUListElement>(null)
  // On a phone the rail is a scroll strip: the ninth item must not sit off-screen with no hint
  // that the strip scrolls. Centring the active item after each navigation keeps it reachable.
  useEffect(() => {
    if (!window.matchMedia('(max-width: 820px)').matches) return
    const link = navRef.current?.querySelector<HTMLElement>('.rail__link.is-active')
    link?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  }, [active])
  // The artist page only lists names that still have a track in the library, so the badge has to
  // count the same way; a follow without a track used to leave the rail one number ahead.
  const followedCount = useMemo(
    () => followedArtists.filter((name) => buildArtist(name, knownTracks).tracks.length > 0).length,
    [followedArtists, knownTracks],
  )
  const badges: Partial<Record<View, number>> = {
    library: liked.length,
    playlists: playlists.length,
    artists: followedCount,
  }
  return (
    <nav className={`rail${railCollapsed ? ' is-collapsed' : ''}`} aria-label={t('nav.discover')}>
      <button className="rail__brand" onClick={() => setView('discover')} aria-label="Leafy">
        <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
          <path d="M16 27c0-9 5-14 12-15-1 8-5 13-12 15Z" fill="currentColor" opacity="0.9" />
          <path d="M16 27c0-7-4-11-10-12 1 6 4 10 10 12Z" fill="currentColor" opacity="0.55" />
        </svg>
        <span>leafy</span>
      </button>
      <ul className="rail__nav" ref={navRef}>
        {ITEMS.map(({ id, label, Icon }) => (
          <li key={id}>
            <button
              className={`rail__link${active === id ? ' is-active' : ''}`}
              onClick={() => setView(id)}
              aria-current={active === id ? 'page' : undefined}
            >
              <Icon size={21} />
              <span>{t(label)}</span>
              {(badges[id] ?? 0) > 0 && <em className="rail__badge">{badges[id]}</em>}
            </button>
          </li>
        ))}
      </ul>
      <button
        className="rail__toggle"
        onClick={toggleRail}
        aria-pressed={railCollapsed}
        aria-label={t(railCollapsed ? 'rail.expand' : 'rail.collapse')}
        title={t(railCollapsed ? 'rail.expand' : 'rail.collapse')}
      >
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
          <path d="M9.5 4.8v14.4" />
          <path d="m15.6 9.4-2.4 2.6 2.4 2.6" />
        </svg>
      </button>
      <div className="rail__foot">
        <button
          className={`rail__account${active === 'account' ? ' is-active' : ''}`}
          onClick={() => setView('account')}
          aria-current={active === 'account' ? 'page' : undefined}
          title={signedIn && account ? account.nickname : t('account.signIn')}
        >
          <span className={`rail__avatar${account?.avatar ? ' has-image' : ''}`}>
            {signedIn && account?.avatar ? <img src={account.avatar} alt="" /> : <b>{signedIn && account ? accountInitial : 'L'}</b>}
          </span>
          <span className="rail__accountText">
            <b>{signedIn && account ? account.nickname : t('account.signIn')}</b>
            <em>{signedIn ? t('account.openProfile') : t('account.localBadge')}</em>
          </span>
        </button>
        <span className="rail__version">v{window.leafy?.version ?? '0.2.3'}</span>
      </div>
    </nav>
  )
}
