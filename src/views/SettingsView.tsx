import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { ADAPTER_BY_ID } from '../sources'
import { SOURCE_META, type SourceId } from '../data/types'
import { applyPreset, DEFAULT_THEME, THEME_PRESETS, type BackgroundMode, type ThemePreset, type WeatherKind } from '../lib/theme'
import { backgroundFromFile } from '../lib/background'
import { clearBackgroundGif, loadBackgroundGif, saveBackgroundGif } from '../lib/backgroundStore'
import type { UpdateStatus } from '../lib/net'
import { clearAutomaticCache, offlineSummary, primeOfflineCache, subscribeOffline, type OfflineSummary } from '../audio/offline'

const KEY_FIELDS: Array<{ id: 'spotify' | 'soundcloud' | 'yandex'; key: 'settings.spotifyToken' | 'settings.soundcloudId' | 'settings.yandexToken' }> = [
  { id: 'spotify', key: 'settings.spotifyToken' },
  { id: 'soundcloud', key: 'settings.soundcloudId' },
  { id: 'yandex', key: 'settings.yandexToken' },
]

const CROSSFADE_CHOICES = [0, 1, 2, 3, 5]
const THEME_LABEL = {
 auto: 'settings.theme.auto',
 leaf: 'settings.theme.leaf',
 night: 'settings.theme.night',
 ember: 'settings.theme.ember',
 mono: 'settings.theme.mono',
} as const
function formatCacheBytes(value: number): string {
  if (!value) return '0 МБ'
  if (value < 1024 * 1024) return Math.max(1, Math.round(value / 1024)) + ' КБ'
  const mb = value / 1024 / 1024
  return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + ' МБ'
}

const WEATHER_LABEL = {
 off: 'settings.weather.off',
 rain: 'settings.weather.rain',
 snow: 'settings.weather.snow',
 leaves: 'settings.weather.leaves',
} as const

export function SettingsView() {
  const {
    t, locale, setLocale, credentials, setCredentials, sourceStatus, setSourceStatus, resetData, setView,
    crossfade, streamPolicy, setStreamSettings, searchSources, setSearchSources,
 discordRpc, setDiscordRpc, cachePlayed, setCachePlayed, cacheLimitMb, setCacheLimitMb, theme, setTheme,
  } = useStore()
  const [cacheSummary, setCacheSummary] = useState<OfflineSummary>(offlineSummary())
  useEffect(() => {
    void primeOfflineCache()
    return subscribeOffline(setCacheSummary)
  }, [])
  const [tab, setTab] = useState<'theme' | 'sources' | 'app'>('theme')
 const [checking, setChecking] = useState<string | null>(null)
 const [wallpaperBusy, setWallpaperBusy] = useState(false)
 const [wallpaperError, setWallpaperError] = useState('')
 const wallpaperInput = useRef<HTMLInputElement | null>(null)
 const [gifBusy, setGifBusy] = useState(false)
 const [gifError, setGifError] = useState('')
 const [gifUrl, setGifUrl] = useState('')
 const [gifInfo, setGifInfo] = useState<{ width: number; height: number; low: boolean; ratio: boolean } | null>(null)
 const gifInput = useRef<HTMLInputElement | null>(null)
 // The field is typed in, so it keeps its own text until the user leaves it. Every other
 // control writes the stored value; this one follows it unless it is being edited.
 const [crossfadeDraft, setCrossfadeDraft] = useState(() => String(crossfade))
 const [crossfadeEditing, setCrossfadeEditing] = useState(false)
 useEffect(() => {
 if (!crossfadeEditing) setCrossfadeDraft(String(crossfade))
 }, [crossfade, crossfadeEditing])
 const commitCrossfade = (raw: string) => {
 const text = raw.replace(',', '.').trim()
 const value = text === '' ? Number.NaN : Number(text)
 if (!Number.isFinite(value)) {
 setCrossfadeDraft(String(crossfade))
 return
 }
 // A hundredth of a millisecond is the smallest step the range slider can offer.
 const next = Math.min(5, Math.max(0, Math.round(value * 10000) / 10000))
 setCrossfadeDraft(String(next))
 if (next !== crossfade) setStreamSettings({ crossfade: next })
 }
  useEffect(() => {
    if (theme.backgroundGif !== 'stored') { setGifUrl(''); return }
    let alive = true
    let url = ''
    void loadBackgroundGif().then((blob) => {
      if (!alive) return
      if (!blob) { setGifError(t('settings.gifMissing')); return }
      url = URL.createObjectURL(blob)
      setGifUrl(url)
      setGifError('')
    }).catch(() => { if (alive) setGifError(t('settings.gifFailed')) })
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [theme.backgroundGif, t])

  const [messages, setMessages] = useState<Record<string, string>>({})
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updatePhase, setUpdatePhase] = useState<'idle' | 'downloading' | 'ready' | 'installing' | 'error'>('idle')
  const [updatePercent, setUpdatePercent] = useState(0)

  const downloadUpdate = async () => {
    const bridge = window.leafy?.updateDownload
    if (!bridge) return
    setUpdatePhase('downloading')
    setUpdatePercent(0)
    try {
      const result = await bridge()
      if (result.ok && result.ready) {
        setUpdatePhase('ready')
        setUpdatePercent(100)
      } else if (result.ok && result.upToDate) {
        setUpdatePhase('idle')
      } else {
        setUpdatePhase('error')
      }
    } catch {
      setUpdatePhase('error')
    }
  }

  const checkUpdate = async (force = true) => {
    const bridge = window.leafy?.updateCheck
    if (!bridge) {
      setUpdate({ ok: false, configured: false, currentVersion: window.leafy?.version ?? '0.2.0', available: false })
      return
    }
    setUpdateBusy(true)
    try {
      const next = await bridge(force)
      setUpdate(next)
      if (next.available) {
        if (next.ready) {
          setUpdatePhase('ready')
          setUpdatePercent(100)
        } else {
          void downloadUpdate()
        }
      } else {
        setUpdatePhase('idle')
      }
    } catch (error) {
      setUpdate({ ok: false, currentVersion: window.leafy?.version ?? '0.2.0', available: false, error: error instanceof Error ? error.message : String(error) })
      setUpdatePhase('idle')
    } finally {
      setUpdateBusy(false)
    }
  }

  useEffect(() => {
    const off = window.leafy?.onUpdateProgress?.((progress) => {
      if (progress.phase === 'download') {
        setUpdatePhase('downloading')
        setUpdatePercent(Math.max(0, Math.min(100, Number(progress.percent) || 0)))
      } else if (progress.phase === 'extract') {
        setUpdatePhase('downloading')
        setUpdatePercent(100)
      } else if (progress.phase === 'ready') {
        setUpdatePhase('ready')
        setUpdatePercent(100)
      } else if (progress.phase === 'error') {
        setUpdatePhase('error')
      }
    })
    return () => { if (off) off() }
  }, [])

  // One press: fetch the payload, swap it in and let the helper relaunch the player.
  const applyUpdate = async () => {
    const download = window.leafy?.updateDownload
    const install = window.leafy?.updateInstall
    if (!download || !install) return
    setUpdatePhase('downloading')
    setUpdatePercent(0)
    try {
      const staged = await download()
      if (!staged.ok) { setUpdatePhase('error'); return }
      if (!staged.ready) { setUpdatePhase('idle'); return }
      setUpdatePhase('installing')
      setUpdatePercent(100)
      const applied = await install(true)
      if (!applied.ok) setUpdatePhase('error')
    } catch {
      setUpdatePhase('error')
    }
  }

  useEffect(() => {
    if (tab === 'app' && update === null && !updateBusy) void checkUpdate(false)
    // The app tab is the only reason to ask the site; opening the page never blocks startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  const check = async (id: 'spotify' | 'soundcloud' | 'yandex') => {
    const adapter = ADAPTER_BY_ID[id]
    if (!adapter) return
    setChecking(id)
    setSourceStatus(id, 'checking')
    try {
      await adapter.search('ambient', credentials)
      setSourceStatus(id, 'ok')
      setMessages((prev) => ({ ...prev, [id]: 'OK' }))
    } catch (error) {
      setSourceStatus(id, 'fail')
      setMessages((prev) => ({ ...prev, [id]: error instanceof Error ? error.message : t('settings.failed') }))
    } finally {
      setChecking(null)
    }
  }

  const pickWallpaper = async (file: File | undefined) => {
    if (!file) return
    setWallpaperBusy(true)
    setWallpaperError('')
    try {
      setTheme({ backgroundMode: 'custom', backgroundImage: await backgroundFromFile(file) })
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      setWallpaperError(reason === 'background-size' ? t('settings.wallpaperTooLarge') : reason === 'background-large' ? t('settings.wallpaperTooLarge') : t('settings.wallpaperFailed'))
    } finally {
      setWallpaperBusy(false)
      if (wallpaperInput.current) wallpaperInput.current.value = ''
    }
  }

  const chooseBackground = (mode: BackgroundMode) => {
    if (mode === 'color') {
      setTheme({ backgroundMode: 'color', background: theme.background || '#07110b', preset: 'custom' })
      return
    }
    setTheme({ backgroundMode: mode })
  }

  const pickGif = async (file: File | undefined) => {
    if (!file) return
    setGifBusy(true)
    setGifError('')
    setGifInfo(null)
    let url = ''
    try {
      if (file.type !== 'image/gif' && !/\.gif$/i.test(file.name)) throw new Error('gif-type')
      if (file.size > 40 * 1024 * 1024) throw new Error('gif-size')
      url = URL.createObjectURL(file)
      const image = new Image()
      image.src = url
      await image.decode()
      const width = image.naturalWidth
      const height = image.naturalHeight
      if (!width || !height) throw new Error('gif-broken')
      const screenWidth = window.screen.width
      const screenHeight = window.screen.height
      const ratio = Math.abs((width / height) / (screenWidth / screenHeight) - 1) > 0.03
      const low = width < screenWidth * 0.8 || height < screenHeight * 0.8
      await saveBackgroundGif(file)
      setGifInfo({ width, height, low, ratio })
      setTheme({ backgroundMode: 'gif', backgroundGif: 'stored' })
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      setGifError(reason === 'gif-size' ? t('settings.gifTooLarge') : reason === 'gif-type' ? t('settings.gifType') : t('settings.gifFailed'))
    } finally {
      if (url) URL.revokeObjectURL(url)
      setGifBusy(false)
      if (gifInput.current) gifInput.current.value = ''
    }
  }

  const removeGif = async () => {
    await clearBackgroundGif().catch(() => undefined)
    setGifInfo(null)
    setGifUrl('')
    setTheme({ backgroundGif: '', backgroundMode: 'cover' })
  }

  return (
    <div className="view view--settings">
 <div className="settings__tabs" role="tablist" aria-label={t('settings.title')}>
 <button role="tab" aria-selected={tab === 'theme'} className={tab === 'theme' ? 'is-active' : ''} onClick={() => setTab('theme')}>{t('settings.tabTheme')}</button>
 <button role="tab" aria-selected={tab === 'sources'} className={tab === 'sources' ? 'is-active' : ''} onClick={() => setTab('sources')}>{t('settings.tabSources')}</button>
 <button role="tab" aria-selected={tab === 'app'} className={tab === 'app' ? 'is-active' : ''} onClick={() => setTab('app')}>{t('settings.tabApp')}</button>
 </div>
      <p className="lede">{t('settings.subtitle')}</p>

 {tab === 'theme' && (
 <section className="panel">
 <header className="shelf__head">
 <div>
 <h2 className="h2">{t('settings.theme')}</h2>
 <p className="shelf__sub">{t('settings.themeHint')}</p>
 </div>
 <button className="textbtn" onClick={() => setTheme({ ...DEFAULT_THEME })}>{t('settings.themeReset')}</button>
 </header>

 <div className="themehead">
 <div className="themecard">
 <strong>{t('settings.themePreset')}</strong>
 <div className="themepresets">
 {(['auto', 'leaf', 'night', 'ember', 'mono'] as const).map((id) => {
 const preset = THEME_PRESETS[id]
 return (
 <button
 key={id}
 className={'themepreset' + (theme.preset === id ? ' is-active' : '')}
 aria-pressed={theme.preset === id}
 onClick={() => setTheme(applyPreset(theme, id))}
 >
 <span
 className={'themepreset__swatch' + (preset.background ? '' : ' themepreset__swatch--auto')}
 style={{
 '--preset-background': preset.background || 'transparent',
 '--preset-accent': preset.accent || 'var(--accent)',
 } as React.CSSProperties}
 />
 <span>{t(THEME_LABEL[id])}</span>
 </button>
 )
 })}
 <button
 className={'themepreset' + (theme.preset === 'custom' ? ' is-active' : '')}
 aria-pressed={theme.preset === 'custom'}
 onClick={() => setTheme(applyPreset(theme, 'custom'))}
 >
 <span className="themepreset__swatch themepreset__swatch--custom" />
 <span>{t('settings.theme.custom')}</span>
 </button>
 </div>
 </div>

 <div className="themecard">
 <strong>{t('settings.themeColors')}</strong>
 <p className="themecard__hint">{t('settings.themeColorsHint')}</p>
 <div className="colorrow">
 <label>{t('settings.themeAccent')}
 <input type="color" value={theme.accent || '#93d9aa'} onChange={(event) => setTheme({ accent: event.target.value, preset: 'custom' })} />
 </label>
 {theme.accent && <button className="textbtn" onClick={() => setTheme({ accent: '' })}>{t('settings.themeClear')}</button>}
 </div>
 <div className="colorrow">
 <label>{t('settings.themeBackground')}
 <input type="color" value={theme.background || '#07110b'} onChange={(event) => setTheme({ background: event.target.value, preset: 'custom' })} />
 </label>
 {theme.background && <button className="textbtn" onClick={() => setTheme({ background: '' })}>{t('settings.themeClear')}</button>}
 </div>
 </div>

 <div className="themecard themecard--wallpaper">
 <strong>{t('settings.backgroundSource')}</strong>
 <p className="themecard__hint">{t('settings.backgroundHint')}</p>
 <div className="segmented segmented--bg" role="group" aria-label={t('settings.backgroundSource')}>
 <button className={theme.backgroundMode === 'cover' ? 'is-active' : ''} aria-pressed={theme.backgroundMode === 'cover'} onClick={() => chooseBackground('cover')}>{t('settings.backgroundCover')}</button>
 <button className={theme.backgroundMode === 'custom' ? 'is-active' : ''} aria-pressed={theme.backgroundMode === 'custom'} onClick={() => chooseBackground('custom')}>{t('settings.backgroundCustom')}</button>
 <button className={theme.backgroundMode === 'color' ? 'is-active' : ''} aria-pressed={theme.backgroundMode === 'color'} onClick={() => chooseBackground('color')}>{t('settings.backgroundColorMode')}</button>
 <button className={theme.backgroundMode === 'gif' ? 'is-active' : ''} aria-pressed={theme.backgroundMode === 'gif'} onClick={() => chooseBackground('gif')}>{t('settings.backgroundGifMode')}</button>
 </div>
 {theme.backgroundMode === 'custom' && (
 <div className="wallpaper">
 <div className="wallpaper__preview" style={theme.backgroundImage ? { backgroundImage: `url("${theme.backgroundImage}")` } : { background: theme.background || 'var(--bg-base)' }}>
 {!theme.backgroundImage && <span>{t('settings.wallpaperEmpty')}</span>}
 </div>
 <div className="wallpaper__actions">
 <button className="btn btn--primary" onClick={() => wallpaperInput.current?.click()} disabled={wallpaperBusy}>{wallpaperBusy ? t('settings.wallpaperWorking') : t('settings.wallpaperChoose')}</button>
 {theme.backgroundImage && <button className="textbtn" onClick={() => setTheme({ backgroundImage: '', backgroundMode: 'cover' })}>{t('settings.wallpaperRemove')}</button>}
 <small>{t('settings.wallpaperNote')}</small>
 </div>
 </div>
 )}
 {theme.backgroundMode === 'color' && (
  <div className="wallpaper">
  <div className="wallpaper__preview" style={{ background: theme.background || '#07110b' }} />
  <div className="wallpaper__actions">
  <label className="wallpaper__color">{t('settings.backgroundColor')}
  <span className="wallpaper__swatch" style={{ background: theme.background || '#07110b' }}>
  <input type="color" value={theme.background || '#07110b'} onChange={(event) => setTheme({ backgroundMode: 'color', background: event.target.value, preset: 'custom' })} />
  </span>
  </label>
  <small>{t('settings.colorNote')}</small>
  </div>
  </div>
  )}
  {theme.backgroundMode === 'gif' && (
  <div className="wallpaper">
  <div className="wallpaper__preview" style={gifUrl ? { backgroundImage: 'url("' + gifUrl + '")' } : { background: theme.background || 'var(--bg-base)' }}>
  {!gifUrl && <span>{t('settings.gifEmpty')}</span>}
  </div>
  <div className="wallpaper__actions">
  <button className="btn btn--primary" onClick={() => gifInput.current?.click()} disabled={gifBusy}>{gifBusy ? t('settings.gifWorking') : t('settings.gifChoose')}</button>
  {theme.backgroundGif === 'stored' && <button className="textbtn" onClick={() => void removeGif()}>{t('settings.gifRemove')}</button>}
  <small>{t('settings.gifNote')}</small>
  </div>
  {gifInfo?.low && <p className="wallpaper__warn">{t('settings.gifLowRes', { width: gifInfo.width, height: gifInfo.height, screenWidth: window.screen.width, screenHeight: window.screen.height })}</p>}
  {gifInfo?.ratio && <p className="wallpaper__warn">{t('settings.gifAspectWarn')}</p>}
  </div>
  )}
  {gifError && <p className="account-error">{gifError}</p>}
{wallpaperError && <p className="account-error">{wallpaperError}</p>}
 <input ref={wallpaperInput} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => void pickWallpaper(event.target.files?.[0])} />
  <input ref={gifInput} hidden type="file" accept="image/gif" onChange={(event) => void pickGif(event.target.files?.[0])} />
 </div>
 </div>

 <div className="settingrows">
 <label className="toggle">
 <input type="checkbox" checked={theme.liveBackground} onChange={(event) => setTheme({ liveBackground: event.target.checked })} />
 <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
 <span className="toggle__text">{t('settings.themeLive')}<em>{t('settings.themeLiveHint')}</em></span>
 </label>
 <label className="toggle">
 <input type="checkbox" checked={theme.glow} onChange={(event) => setTheme({ glow: event.target.checked })} />
 <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
 <span className="toggle__text">{t('settings.themeGlow')}<em>{t('settings.themeGlowHint')}</em></span>
 </label>
 <label className="toggle">
 <input type="checkbox" checked={theme.animatedSeek} onChange={(event) => setTheme({ animatedSeek: event.target.checked })} />
 <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
 <span className="toggle__text">{t('settings.themeSeek')}<em>{t('settings.themeSeekHint')}</em></span>
 </label>
 <div className="settingrow settingrow--stack">
 <div className="settingrow__text"><strong>{t('settings.themeGrain')}</strong><p>{t('settings.themeGrainHint')}</p></div>
 <div className="crossfade__row">
 <input className="crossfade__range" type="range" min={0} max={25} step={1} value={Math.round(theme.grain * 100)} aria-label={t('settings.themeGrain')} onChange={(event) => setTheme({ grain: Number(event.target.value) / 100 })} />
 <span className="themevalue">{Math.round(theme.grain * 100)}%</span>
 </div>
 </div>
 <div className="settingrow settingrow--stack">
 <div className="settingrow__text"><strong>{t('settings.weather')}</strong><p>{t('settings.weatherHint')}</p></div>
 <div className="segmented" role="group" aria-label={t('settings.weather')}>
 {(['off', 'rain', 'snow', 'leaves'] as const).map((kind) => (
 <button key={kind} className={theme.weather === kind ? 'is-active' : ''} aria-pressed={theme.weather === kind} onClick={() => setTheme({ weather: kind })}>
 {t(WEATHER_LABEL[kind])}
 </button>
 ))}
 </div>
 {theme.weather !== 'off' && (
 <div className="crossfade__row">
 <input className="crossfade__range" type="range" min={0} max={100} step={5} value={Math.round(theme.weatherLevel * 100)} aria-label={t('settings.weatherLevel')} onChange={(event) => setTheme({ weatherLevel: Number(event.target.value) / 100 })} />
 <span className="themevalue">{Math.round(theme.weatherLevel * 100)}%</span>
 </div>
 )}
 </div>
 </div>
 </section>
 )}


      <section className="panel" hidden={tab !== 'app'}>
        <header className="shelf__head">
          <h2 className="h2">{t('settings.language')}</h2>
        </header>
        <div className="segmented segmented--lg">
          <button className={locale === 'ru' ? 'is-active' : ''} onClick={() => setLocale('ru')}>Русский</button>
          <button className={locale === 'en' ? 'is-active' : ''} onClick={() => setLocale('en')}>English</button>
        </div>
      </section>

      <section className="panel" hidden={tab !== 'app'}>
        <header className="shelf__head">
          <div>
            <h2 className="h2">{t('settings.playback')}</h2>
            <p className="shelf__sub">{t('settings.playbackHint')}</p>
          </div>
        </header>

        <div className="settingrows">
          <div className="settingrow settingrow--stack">
 <div className="settingrow__text">
 <strong>{t('settings.crossfade')}</strong>
 <p>{t('settings.crossfadeHint')}</p>
 </div>
 <div className="crossfade">
 <div className="crossfade__row">
 <input
 className="crossfade__range"
 type="range"
 min={0}
 max={5}
 step={0.01}
 value={crossfade}
 aria-label={t('settings.crossfade')}
 onChange={(event) => setStreamSettings({ crossfade: Number(event.target.value) })}
 />
 <label className="crossfade__value">
 <input
 type="number"
 min={0}
 max={5}
 step={0.0001}
 inputMode="decimal"
 value={crossfadeDraft}
 aria-label={t('settings.crossfadeMs')}
 onFocus={() => setCrossfadeEditing(true)}
 onChange={(event) => setCrossfadeDraft(event.target.value)}
 onBlur={() => {
 setCrossfadeEditing(false)
 commitCrossfade(crossfadeDraft)
 }}
 onKeyDown={(event) => {
 if (event.key === 'Enter') {
 event.preventDefault()
 commitCrossfade(crossfadeDraft)
 event.currentTarget.blur()
 }
 }}
 />
 <span>{crossfade > 0 && crossfade < 1 ? t('common.ms') : t('common.sec')}</span>
 </label>
 </div>
 <div className="segmented" role="group" aria-label={t('settings.crossfade')}>
 {CROSSFADE_CHOICES.map((value) => (
 <button
 key={value}
 className={Math.abs(crossfade - value) < 0.0001 ? 'is-active' : ''}
 aria-pressed={Math.abs(crossfade - value) < 0.0001}
 onClick={() => setStreamSettings({ crossfade: value })}
 >
 {value === 0 ? t('settings.crossfadeOff') : `${value} ${t('common.sec')}`}
 </button>
 ))}
 </div>
 <p className="crossfade__hint">
 {crossfade === 0
 ? t('settings.crossfadeOffHint')
 : crossfade < 1
 ? `${Math.round(crossfade * 1000)} ${t('common.ms')}`
 : `${crossfade.toString().replace('.', ',')} ${t('common.sec')}`}
 </p>
 </div>
</div>

<div className="settingrow settingrow--stack">
            <div className="settingrow__text">
              <strong>{t('settings.fallbacks')}</strong>
              <p>{t('settings.fallbacksHint')}</p>
            </div>
            <div className="toggles">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={streamPolicy.youtube}
                  onChange={(event) => setStreamSettings({ streamPolicy: { youtube: event.target.checked } })}
                />
                <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
                <span className="toggle__text">
                  {t('settings.allowYoutube')}
                  <em>{t('settings.allowYoutubeHint')}</em>
                </span>
              </label>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={streamPolicy.previews}
                  onChange={(event) => setStreamSettings({ streamPolicy: { previews: event.target.checked } })}
                />
                <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
                <span className="toggle__text">
                  {t('settings.allowPreviews')}
                  <em>{t('settings.allowPreviewsHint')}</em>
                </span>
              </label>
            </div>
            {!streamPolicy.youtube && !streamPolicy.previews && (
              <p className="settings__warn">{t('settings.noFallbacks')}</p>
            )}
          </div>
        </div>
      </section>

      <section className="panel" hidden={tab !== 'app'}>
        <header className="shelf__head">
          <div>
            <h2 className="h2">{t('download.cacheStorage')}</h2>
            <p className="shelf__sub">{t('download.autoHint')}</p>
          </div>
        </header>
        <div className="settingrows">
          <div className="settingrow settingrow--stack">
            <div className="settingrow__text">
              <strong>{t('download.auto')}</strong>
              <p>{t('download.autoHint')}</p>
            </div>
            <label className="toggle">
              <input type="checkbox" checked={cachePlayed} onChange={(event) => setCachePlayed(event.target.checked)} />
              <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
              <span className="toggle__text">
                {t('download.auto')}
                <em>{t('download.autoHint')}</em>
              </span>
            </label>
            <div className="cachebox">
              <div className="cachebox__head">
                <span>{t('download.limit')}</span>
                <strong>{cacheLimitMb >= 1024 ? (cacheLimitMb / 1024).toFixed(cacheLimitMb % 1024 ? 1 : 0) + ' ГБ' : cacheLimitMb + ' МБ'}</strong>
              </div>
              <div className="segmented" role="group" aria-label={t('download.limit')}>
                {[512, 1024, 2048, 4096].map((value) => (
                  <button key={value} className={cacheLimitMb === value ? 'is-active' : ''} onClick={() => setCacheLimitMb(value)}>
                    {value >= 1024 ? value / 1024 + ' ГБ' : value + ' МБ'}
                  </button>
                ))}
              </div>
              <div className="cachebox__foot">
                <span>{t('download.usage', { size: formatCacheBytes(cacheSummary.bytes), count: cacheSummary.count })}</span>
                <button
                  type="button"
                  className="linkbtn"
                  disabled={cacheSummary.count === cacheSummary.pinnedCount}
                  onClick={() => { void clearAutomaticCache() }}
                >
                  {t('download.clearAuto')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="panel" hidden={tab !== 'sources'}>
 <header className="shelf__head">
 <div>
 <h2 className="h2">{t('settings.discord')}</h2>
 <p className="shelf__sub">{t('settings.discordHint')}</p>
 </div>
 </header>
 <div className="toggles">
 <label className="toggle">
 <input type="checkbox" checked={discordRpc} onChange={(event) => setDiscordRpc(event.target.checked)} />
 <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
 <span className="toggle__text">
 {t('settings.discordOn')}
 <em>{t('settings.discordOnHint')}</em>
 </span>
 </label>
 </div>
 </section>

 <section className="panel" hidden={tab !== 'sources'}>
 <header className="shelf__head">
 <div>
 <h2 className="h2">{t('settings.loadSources')}</h2>
 <p className="shelf__sub">{t('settings.loadSourcesHint')}</p>
 </div>
 </header>

 <div className="toggles">
 {(['soundcloud', 'youtube'] as const).map((id) => {
 const meta = SOURCE_META[id]
 const on = searchSources.includes(id)
 return (
 <label className="toggle" key={id}>
 <input
 type="checkbox"
 checked={on}
 onChange={() => setSearchSources(on ? searchSources.filter((item) => item !== id) : [...searchSources, id])}
 />
 <span className="toggle__track" aria-hidden="true"><span className="toggle__thumb" /></span>
 <span className="toggle__text">
 <span className="toggle__name"><span className="sourcekey__dot" style={{ background: meta.color }} /> {meta.label}</span>
 <em>{t(id === 'soundcloud' ? 'settings.loadSoundcloudHint' : 'settings.loadYoutubeHint')}</em>
 </span>
 </label>
 )
 })}
 </div>
 {searchSources.length === 0 && <p className="settings__warn">{t('settings.loadSourcesEmpty')}</p>}
</section>
<section className="panel" hidden={tab !== 'sources'}>
        <header className="shelf__head">
          <div>
            <h2 className="h2">{t('settings.sources')}</h2>
            <p className="shelf__sub">{t('settings.sourcesHint')}</p>
          </div>
        </header>

        <div className="sourcekeys">
          {KEY_FIELDS.map((field) => {
            const meta = SOURCE_META[field.id as SourceId]
            const value = credentials[field.id]
            return (
              <div className="sourcekey" key={field.id}>
                <div className="sourcekey__head">
                  <span className="sourcekey__dot" style={{ background: meta.color }} />
                  <span className="sourcekey__name">{meta.label}</span>
                  <span className={`sourcekey__state is-${sourceStatus[field.id]}`}>
                    {sourceStatus[field.id] === 'ok' ? t('settings.connected')
                      : sourceStatus[field.id] === 'fail' ? t('settings.failed')
                        : sourceStatus[field.id] === 'checking' ? '…'
                          : t('settings.untested')}
                  </span>
                </div>
                <div className="sourcekey__row">
                  <input
                    className="field"
                    type="password"
                    value={value}
                    placeholder={t(field.key)}
                    aria-label={t(field.key)}
                    onChange={(event) => setCredentials({ [field.id]: event.target.value })}
                    spellCheck={false}
                  />
                  <button className="btn" onClick={() => void check(field.id)} disabled={checking === field.id || (!value && field.id !== 'soundcloud')}>
                    {checking === field.id ? <span className="spinner spinner--dark" /> : t('settings.check')}
                  </button>
                  <button
                    className="btn btn--ghost"
                    onClick={() => {
                      setCredentials({ [field.id]: '' })
                      setSourceStatus(field.id, 'idle')
                    }}
                    disabled={!value}
                  >
                    {t('settings.clear')}
                  </button>
                </div>
                {messages[field.id] && <p className="sourcekey__msg">{messages[field.id]}</p>}
                <p className="sourcekey__hint">{ADAPTER_BY_ID[field.id]?.hint?.[locale]}</p>
              </div>
            )
          })}
        </div>
      </section>

      <section className="panel panel--split">
        <div>
          <h2 className="h2">{t('settings.updates')}</h2>
          <p className="note note--wide">
            {update?.available
              ? updatePhase === 'ready'
                ? t('settings.updateReady').replace('{version}', update.latestVersion ?? '')
                : updatePhase === 'downloading'
                  ? t('settings.updateDownloading').replace('{percent}', String(updatePercent))
                  : updatePhase === 'installing'
                    ? t('settings.updateInstalling')
                    : updatePhase === 'error'
                      ? t('settings.updateFailed')
                      : t('settings.updateAvailable').replace('{version}', update.latestVersion ?? '')
              : update?.ok && update.configured === false
                ? t('settings.updateLocal')
                : update?.ok
                  ? t('settings.updateCurrent')
                  : update?.error
                    ? t('settings.updateError')
                    : t('settings.updateHint')}
          </p>
        </div>
        <div className="panel__actions">
          {update?.available && (
            <button
              className="btn btn--primary"
              onClick={() => void applyUpdate()}
              disabled={updatePhase === 'installing'}
            >
              {updatePhase === 'installing' ? t('settings.updateInstalling') : t('settings.updateApply')}
            </button>
          )}
          <button className="btn" onClick={() => void checkUpdate(true)} disabled={updateBusy}>
            {updateBusy ? t('settings.updateChecking') : t('settings.updateCheck')}
          </button>
        </div>
      </section>

      <section className="panel panel--split">
        <div>
          <h2 className="h2">{t('settings.about')}</h2>
          <p className="note note--wide">{t('settings.aboutBody')}</p>
        </div>
        <div className="panel__actions">
          <span className="version">Leafy v{update?.currentVersion ?? window.leafy?.version ?? '0.2.0'}</span>
          <button className="btn btn--danger" onClick={resetData}>{t('settings.clearData')}</button>
        </div>
      </section>
    </div>
  )
}
