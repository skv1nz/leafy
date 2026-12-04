import { useEffect, useState } from 'react'
import { useStore } from '../state/store'
import { ADAPTER_BY_ID } from '../sources'
import { SOURCE_META, type SourceId } from '../data/types'
import { applyPreset, DEFAULT_THEME, THEME_PRESETS, type ThemePreset, type WeatherKind } from '../lib/theme'
import type { UpdateStatus } from '../lib/net'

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
 discordRpc, setDiscordRpc, theme, setTheme,
  } = useStore()
  const [tab, setTab] = useState<'theme' | 'sources' | 'app'>('theme')
 const [checking, setChecking] = useState<string | null>(null)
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
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)

  const checkUpdate = async (force = true) => {
    const bridge = window.leefy?.updateCheck
    if (!bridge) {
      setUpdate({ ok: false, configured: false, currentVersion: window.leefy?.version ?? '0.2.0', available: false })
      return
    }
    setUpdateBusy(true)
    try {
      setUpdate(await bridge(force))
    } catch (error) {
      setUpdate({ ok: false, currentVersion: window.leefy?.version ?? '0.2.0', available: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setUpdateBusy(false)
    }
  }

  useEffect(() => {
    if (tab === 'app' && update === null && !updateBusy) void checkUpdate(false)
    // The app tab is the only reason to ask GitHub; opening the page never blocks startup.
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
              ? t('settings.updateAvailable').replace('{version}', update.latestVersion ?? '')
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
          {update?.available && update.url && (
            <button className="btn btn--primary" onClick={() => { void window.leefy?.openExternal?.(update.url as string) }}>
              {t('settings.updateDownload')}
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
          <span className="version">Leefy v{update?.currentVersion ?? window.leefy?.version ?? '0.2.0'}</span>
          <button className="btn btn--danger" onClick={resetData}>{t('settings.clearData')}</button>
        </div>
      </section>
    </div>
  )
}
