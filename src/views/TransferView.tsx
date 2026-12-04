import { useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { ImportError, detectPlatform, importFromUrl, matchImportedTracks, parseLines, type ImportedCollection, type ImportPlatform } from '../lib/musicImport'
import type { TranslationKey } from '../i18n'
import { IconCheck, IconSpark, IconTransfer } from '../components/Icons'

const PLATFORMS: Array<{ id: ImportPlatform; name: string; short: string; color: string; example: string }> = [
  { id: 'spotify', name: 'Spotify', short: 'S', color: '#1ed760', example: 'https://open.spotify.com/playlist/…' },
  { id: 'yandex', name: 'Яндекс Музыка', short: 'Я', color: '#ffcc00', example: 'https://music.yandex.ru/users/…/playlists/…' },
  { id: 'soundcloud', name: 'SoundCloud', short: 'SC', color: '#ff7043', example: 'https://soundcloud.com/…/sets/…' },
]

function errorKey(error: unknown): TranslationKey {
  if (error instanceof ImportError) {
    const tail = error.code.split('.').pop() ?? 'unknown'
    return ('transfer.error.' + tail) as TranslationKey
  }
  return 'transfer.error.generic'
}

function statusText(t: (key: TranslationKey) => string, error: unknown): string {
  const key = errorKey(error)
  const text = t(key)
  return text === key ? t('transfer.error.generic') : text
}

export function TransferView() {
  const {
    t, locale, credentials, setView, createPlaylist, addTracksToPlaylist, openPlaylist,
  } = useStore()
  const [mode, setMode] = useState<'url' | 'lines'>('url')
  const [url, setUrl] = useState('')
  const [platform, setPlatform] = useState<ImportPlatform>('spotify')
  const [lines, setLines] = useState('')
  const [collection, setCollection] = useState<ImportedCollection | null>(null)
  const [reading, setReading] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0, matched: 0 })
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ playlistId: string; matched: number; unmatched: number } | null>(null)

  const detected = useMemo(() => detectPlatform(url), [url])
  const activePlatform = detected ?? platform
  const activeMeta = PLATFORMS.find((item) => item.id === activePlatform) ?? PLATFORMS[0]
  const spotifyReady = Boolean(credentials.spotify.trim())
  const yandexReady = Boolean(credentials.yandex.trim())

  const reset = () => {
    setCollection(null)
    setResult(null)
    setError('')
    setProgress({ done: 0, total: 0, matched: 0 })
  }

  const analyze = async () => {
    setError('')
    setResult(null)
    setCollection(null)
    setReading(true)
    try {
      if (mode === 'lines') {
        const parsed = parseLines(lines)
        if (!parsed.length) throw new ImportError('transfer.emptyInput')
        setCollection({ platform: 'lines', kind: 'lines', title: t('transfer.linesTitle'), url: '', tracks: parsed })
      } else {
        if (!url.trim()) throw new ImportError('transfer.emptyInput')
        const found = await importFromUrl(url, credentials)
        setCollection(found)
      }
    } catch (caught) {
      setError(statusText(t, caught))
    } finally {
      setReading(false)
    }
  }

  const transfer = async () => {
    if (!collection) return
    setError('')
    setTransferring(true)
    setProgress({ done: 0, total: collection.tracks.length, matched: 0 })
    try {
      const matched = await matchImportedTracks(collection.tracks, credentials, (done, total, found) => {
        setProgress({ done, total, matched: found })
      })
      if (!matched.matched.length) throw new ImportError('transfer.noMatch')
      const name = collection.title || t('transfer.defaultName')
      const playlistId = createPlaylist(name)
      addTracksToPlaylist(playlistId, matched.matched.map((item) => item.track))
      setResult({ playlistId, matched: matched.matched.length, unmatched: matched.unmatched.length })
    } catch (caught) {
      setError(statusText(t, caught))
    } finally {
      setTransferring(false)
    }
  }

  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0

  return (
    <div className="view transfer-view">
      <header className="transfer-head">
        <button className="account-back" onClick={() => setView('account')}>← {t('transfer.back')}</button>
        <span className="account-eyebrow"><IconTransfer size={14} /> {t('transfer.eyebrow')}</span>
        <h1>{t('transfer.title')}</h1>
        <p>{t('transfer.lead')}</p>
      </header>

      <div className="transfer-layout">
        <section className="account-panel transfer-card">
          <div className="transfer-modes" role="tablist" aria-label={t('transfer.title')}>
            <button role="tab" aria-selected={mode === 'url'} className={mode === 'url' ? 'is-active' : ''} onClick={() => { setMode('url'); reset() }}>{t('transfer.byLink')}</button>
            <button role="tab" aria-selected={mode === 'lines'} className={mode === 'lines' ? 'is-active' : ''} onClick={() => { setMode('lines'); reset() }}>{t('transfer.byList')}</button>
          </div>

          {mode === 'url' ? (
            <>
              <div className="transfer-platforms" role="group" aria-label={t('transfer.platform')}>
                {PLATFORMS.map((item) => (
                  <button key={item.id} className={`transfer-platform${activePlatform === item.id ? ' is-active' : ''}`} onClick={() => setPlatform(item.id)} aria-pressed={activePlatform === item.id}>
                    <span className="transfer-platform__mark" style={{ '--platform-color': item.color } as React.CSSProperties}>{item.short}</span>
                    <span><b>{item.name}</b><em>{item.id === 'spotify' ? (spotifyReady ? t('transfer.keyReady') : t('transfer.publicLink')) : item.id === 'yandex' ? (yandexReady ? t('transfer.keyReady') : t('transfer.tokenNeeded')) : t('transfer.noKey')}</em></span>
                  </button>
                ))}
              </div>
              <label className="field transfer-urlfield">
                <span>{t('transfer.link')}</span>
                <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder={activeMeta.example} spellCheck={false} />
                <em>{detected ? t('transfer.detected') : t('transfer.autoDetect')}</em>
              </label>
            </>
          ) : (
            <label className="field transfer-urlfield">
              <span>{t('transfer.listLabel')}</span>
              <textarea value={lines} onChange={(event) => setLines(event.target.value)} rows={8} placeholder={t('transfer.listPlaceholder')} />
              <em>{t('transfer.listHint')}</em>
            </label>
          )}

          <div className="transfer-actions">
            <button className="btn btn--primary" onClick={() => void analyze()} disabled={reading || !!(mode === 'url' ? !url.trim() : !lines.trim())}>
              {reading ? t('transfer.reading') : t('transfer.read')}
            </button>
            <button className="textbtn" onClick={() => setView('settings')}>{t('transfer.keys')}</button>
          </div>
          <p className="account-fineprint">{t('transfer.keysHint')}</p>
          {error && <p className="account-error" role="alert">{error}</p>}
        </section>

        <aside className="account-panel transfer-aside">
          <span className="transfer-aside__icon"><IconSpark size={18} /></span>
          <h2>{t('transfer.autoTitle')}</h2>
          <p>{t('transfer.autoHint')}</p>
          <ul className="transfer-steps">
            <li><span>1</span>{t('transfer.stepOne')}</li>
            <li><span>2</span>{t('transfer.stepTwo')}</li>
            <li><span>3</span>{t('transfer.stepThree')}</li>
          </ul>
        </aside>
      </div>

      {collection && (
        <section className="account-panel transfer-preview">
          <header className="transfer-preview__head">
            <div>
              <span className="account-eyebrow">{collection.platform === 'lines' ? t('transfer.byList') : activeMeta.name}</span>
              <h2>{collection.title}</h2>
              <p>{t('transfer.tracksFound')} {collection.tracks.length}{collection.note ? ` · ${t(collection.note as TranslationKey)}` : ''}</p>
            </div>
            {!result && <button className="btn btn--primary" onClick={() => void transfer()} disabled={transferring}>{transferring ? t('transfer.matching') : t('transfer.start')}</button>}
          </header>

          {transferring && (
            <div className="transfer-progress">
              <div className="transfer-progress__bar"><span style={{ width: `${percent}%` }} /></div>
              <div className="transfer-progress__meta"><span>{progress.done} / {progress.total}</span><span>{t('transfer.matchedSoFar')}: {progress.matched}</span></div>
            </div>
          )}

          {!result ? (
            <ol className="transfer-list">
              {collection.tracks.slice(0, 8).map((item, index) => (
                <li key={`${item.title}-${index}`}>
                  <span className="transfer-list__num">{String(index + 1).padStart(2, '0')}</span>
                  <span><b>{item.title}</b><em>{item.artist || t('transfer.unknownArtist')}{item.album ? ` · ${item.album}` : ''}</em></span>
                  {item.duration > 0 && <time>{Math.floor(item.duration / 60)}:{String(item.duration % 60).padStart(2, '0')}</time>}
                </li>
              ))}
            </ol>
          ) : (
            <div className="transfer-done">
              <span className="transfer-done__check"><IconCheck size={26} /></span>
              <div>
                <h3>{t('transfer.doneTitle')}</h3>
                <p>{t('transfer.doneHint').replace('{matched}', String(result.matched)).replace('{unmatched}', String(result.unmatched))}</p>
                <div className="transfer-actions">
                  <button className="btn btn--primary" onClick={() => openPlaylist(result.playlistId)}>{t('transfer.openPlaylist')}</button>
                  <button className="textbtn" onClick={() => { reset(); setUrl(''); setLines('') }}>{t('transfer.another')}</button>
                </div>
              </div>
            </div>
          )}
          {collection.tracks.length > 8 && <p className="account-fineprint">{t('transfer.moreTracks').replace('{n}', String(collection.tracks.length - 8))}</p>}
        </section>
      )}
    </div>
  )
}
