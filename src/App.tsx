import { Suspense, lazy, useEffect, useRef } from 'react'
import { Background } from './components/Background'
import { PlayerBar } from './components/PlayerBar'
import { TrayBridge } from './components/TrayBridge'
import { YouTubeNotice } from './components/YouTubeNotice'
import { UpdateBanner } from './components/UpdateBanner'
import { DownloadDialog } from './components/DownloadDialog'
import { Rail } from './components/Rail'
import { TopBar } from './components/TopBar'
import { NowPlaying } from './components/NowPlaying'
import { Shortcuts } from './components/Shortcuts'
import { DiscoverView } from './views/DiscoverView'
import { LibraryView } from './views/LibraryView'
import { SearchView } from './views/SearchView'
// Secondary screens are split out: they never block first paint.
const StatsView = lazy(() => import('./views/StatsView').then((module) => ({ default: module.StatsView })))
const RecapView = lazy(() => import('./views/RecapView').then((module) => ({ default: module.RecapView })))
const EqualizerView = lazy(() => import('./views/EqualizerView').then((module) => ({ default: module.EqualizerView })))
const SettingsView = lazy(() => import('./views/SettingsView').then((module) => ({ default: module.SettingsView })))
const PlaylistsView = lazy(() => import('./views/PlaylistsView').then((module) => ({ default: module.PlaylistsView })))
const PlaylistView = lazy(() => import('./views/PlaylistView').then((module) => ({ default: module.PlaylistView })))
const ArtistsView = lazy(() => import('./views/ArtistsView').then((module) => ({ default: module.ArtistsView })))
const ArtistView = lazy(() => import('./views/ArtistView').then((module) => ({ default: module.ArtistView })))
const ReleasesView = lazy(() => import('./views/ReleasesView').then((module) => ({ default: module.ReleasesView })))
const AccountView = lazy(() => import('./views/AccountView').then((module) => ({ default: module.AccountView })))
const TransferView = lazy(() => import('./views/TransferView').then((module) => ({ default: module.TransferView })))
import { useStore, type View } from './state/store'
import { engine } from './audio/engine'
import { paletteVars } from './lib/color'
import { recapSeason } from './lib/recapSeason'
import { themeIsLight, themeVars } from './lib/theme'

const WAYS: View[] = ['discover', 'search', 'library', 'playlists', 'artists', 'releases', 'stats', 'equalizer', 'settings']

export function App() {
  const {
    view, palette, togglePlay, next, prev, seek, playing, volume, setVolume, setView,
    toggleLike, currentId, helpOpen, setHelpOpen, playlistId, artistName, playbackRate, setPlaybackRate, railCollapsed,
 canGoBack, canGoForward, goBack, goForward, theme,
  } = useStore()
  // Muting is not a volume of zero: the slider stays where the listener left it.
  const loudRef = useRef(volume > 0 ? volume : 0.78)

  useEffect(() => {
    if (volume > 0) loudRef.current = volume
  }, [volume])

  // The recap has no rail tab; it is a seasonal page. If an old shortcut or a direct route lands
  // on it outside December and the first days of January, send the listener home.
  useEffect(() => {
    if (view === 'recap' && !recapSeason().open) setView('discover')
  }, [view, setView])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key === 'Escape') {
        setHelpOpen(false)
        return
      }
      const typing = Boolean(target && (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable
      ))
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
 event.preventDefault()
 if (event.key === 'ArrowLeft') goBack()
 else goForward()
 return
 }
 if (typing || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.code === 'Space') {
        event.preventDefault()
        togglePlay()
        return
      }
      if (event.key === '?' || (event.code === 'Slash' && event.shiftKey)) {
        event.preventDefault()
        setHelpOpen(!helpOpen)
        return
      }
      if (event.key === '/' || event.code === 'Slash') {
        event.preventDefault()
        setView('search')
        window.setTimeout(() => {
 const input = document.querySelector<HTMLInputElement>('.searchhero input') ?? document.querySelector<HTMLInputElement>('.searchbox input')
 input?.focus()
 }, 0)
        return
      }
      if (event.code === 'KeyM') {
        event.preventDefault()
        setVolume(volume > 0 ? 0 : loudRef.current)
        return
      }
      if (event.code === 'KeyN') { next(); return }
      if (event.code === 'KeyP') { prev(); return }
      if (event.code === 'KeyL') { if (currentId) toggleLike(currentId); return }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (event.shiftKey) next()
        else seek(engine.position() + 5)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        if (event.shiftKey) prev()
        else seek(engine.position() - 5)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setVolume(Math.min(1, volume + 0.05))
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setVolume(Math.max(0, volume - 0.05))
        return
      }
      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
      event.preventDefault()
      const step = event.code === 'BracketLeft' ? -0.05 : 0.05
      setPlaybackRate(Math.round((playbackRate + step) * 100) / 100)
      return
    }
    if (event.code.startsWith('Digit')) {
        const index = Number(event.code.slice(5)) - 1
        if (index >= 0 && index < WAYS.length) setView(WAYS[index])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, next, prev, seek, volume, setVolume, setView, toggleLike, currentId, helpOpen, setHelpOpen, playbackRate, setPlaybackRate, goBack, goForward])

  const style = { ...(palette ? paletteVars(palette) : {}), ...themeVars(theme) } as React.CSSProperties

  return (
    <>
      <Background palette={palette} playing={playing} theme={theme} />
      <div
 className={`app${railCollapsed ? ' is-collapsed' : ''}`}
 style={style}
 data-playing={playing}
 data-light={themeIsLight(theme) ? 'true' : undefined}
 data-glow={theme.glow ? 'true' : 'false'}
 data-seek={theme.animatedSeek ? 'true' : 'false'}
 data-live={theme.liveBackground ? 'true' : 'false'}
 >
        <Rail />
        <main className="stage">
          <TopBar />
          <UpdateBanner />
          <div className="stage__scroll" key={`${view}:${playlistId ?? ''}:${artistName ?? ''}`}>
            <Suspense fallback={<div className="view" />}>
              {view === 'discover' && <DiscoverView />}
              {view === 'search' && <SearchView />}
              {view === 'library' && <LibraryView />}
              {view === 'playlists' && <PlaylistsView />}
              {view === 'playlist' && <PlaylistView />}
              {view === 'artists' && <ArtistsView />}
              {view === 'artist' && <ArtistView />}
              {view === 'releases' && <ReleasesView />}
              {view === 'stats' && <StatsView />}
              {view === 'recap' && <RecapView />}
              {view === 'equalizer' && <EqualizerView />}
              {view === 'settings' && <SettingsView />}
              {view === 'account' && <AccountView />}
              {view === 'transfer' && <TransferView />}
            </Suspense>
          </div>
        </main>
        <NowPlaying />
        <PlayerBar />
        <YouTubeNotice />
        <DownloadDialog />
        <TrayBridge />
        <Shortcuts open={helpOpen} onClose={() => setHelpOpen(false)} />
      </div>
    </>
  )
}
