import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../state/store'
import type { Track } from '../data/types'
import { SOURCE_META } from '../data/types'
import { Cover } from './Cover'
import { IconClose, IconDownload } from './Icons'
import { DOWNLOAD_EVENT } from '../lib/downloadBus'
import {
  DownloadError, downloadName, prepareDownload, saveDownload,
  type DownloadFormat, type DownloadStage,
} from '../audio/download'

const FORMATS: Array<{ id: DownloadFormat; label: string }> = [
  { id: 'mp3', label: 'MP3' },
  { id: 'ogg', label: 'OGG' },
  { id: 'wav', label: 'WAV' },
  { id: 'original', label: 'ORIG' },
]

const MP3_RATES = [128, 192, 256, 320]
const OGG_RATES = [96, 160, 224]

export function DownloadDialog() {
  const { credentials, t, locale } = useStore()
  const [track, setTrack] = useState<Track | null>(null)
  const [format, setFormat] = useState<DownloadFormat>('mp3')
  const [bitrate, setBitrate] = useState(320)
  const [cover, setCover] = useState(true)
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState<DownloadStage>('resolve')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [preview, setPreview] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)
  const busyRef = useRef(false)
  busyRef.current = busy

  useEffect(() => {
    const onOpen = (event: Event) => {
      const next = (event as CustomEvent<Track>).detail
      if (!next) return
      controllerRef.current?.abort()
      setTrack(next)
      setError('')
      setDone('')
      setPreview(false)
      setProgress(0)
      setBusy(false)
      setStage('resolve')
    }
    window.addEventListener(DOWNLOAD_EVENT, onOpen)
    return () => window.removeEventListener(DOWNLOAD_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (!track) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [track])

  const close = () => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setBusy(false)
    setTrack(null)
  }

  if (!track) return null

  const rates = format === 'mp3' ? MP3_RATES : format === 'ogg' ? OGG_RATES : []
  const stageText = stage === 'resolve' ? t('download.resolve')
    : stage === 'download' ? t('download.fetching')
      : stage === 'decode' ? t('download.decode')
        : stage === 'encode' ? t('download.encode', { format: format.toUpperCase() })
          : t('download.saving')

  const pickFormat = (next: DownloadFormat) => {
    setFormat(next)
    if (next === 'mp3') setBitrate(320)
    if (next === 'ogg') setBitrate(160)
    if (next === 'wav') setBitrate(1411)
    if (next === 'original') setBitrate(0)
  }

  const run = async () => {
    if (busyRef.current) return
    setBusy(true)
    setError('')
    setDone('')
    setPreview(false)
    setProgress(0)
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const result = await prepareDownload(track, credentials, { format, bitrate, cover }, (value) => {
        setStage(value.stage)
        setProgress(value.value)
      }, controller.signal)
      if (controller.signal.aborted) return
      setPreview(result.previewOnly)
      setStage('save')
      setProgress(0.99)
      const name = downloadName(track, result.extension)
      const saved = await saveDownload(result, name)
      if (saved.canceled) {
        setProgress(0)
        setStage('resolve')
        return
      }
      if (!saved.ok) throw new Error(saved.error || t('download.error', { error: 'save' }))
      setDone(t('download.done', { name }))
      setProgress(1)
    } catch (caught) {
      if (controller.signal.aborted) return
      if (caught instanceof DownloadError && caught.code === 'no-stream') setError(t(track.source === 'youtube' ? 'download.noStream' : 'download.noStreamOther'))
      else if (caught instanceof DownloadError && caught.code === 'quota') setError(t('download.cacheFailed', { error: caught.message }))
      else setError(t('download.error', { error: caught instanceof Error ? caught.message : String(caught) }))
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  // Portalled past .app: that container owns a stacking context, so a fixed sheet inside it
  // cannot paint above the full-screen lyrics portal no matter what z-index it asks for.
  return createPortal(
    <div className="sheet sheet--download" role="dialog" aria-modal="true" aria-label={t('download.title')} onClick={() => { if (!busy) close() }}>
      <div className="sheet__panel dl" onClick={(event) => event.stopPropagation()}>
        <div className="sheet__head">
          <div className="dl__heading">
            <span className="dl__kicker"><IconDownload size={15} /> {t('download.title')}</span>
            <h2>{track.title}</h2>
          </div>
          <button type="button" className="iconbtn" onClick={close} aria-label={t('download.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="dl__track">
          <Cover track={track} size={58} radius={12} />
          <div className="dl__meta">
            <span>{track.artist}</span>
            <span>{track.album && track.album !== SOURCE_META[track.source].label ? track.album + ' · ' + SOURCE_META[track.source].label : SOURCE_META[track.source].label}</span>
            <span>{t('download.sourceNote', { source: SOURCE_META[track.source].label })}</span>
          </div>
        </div>

        <div className="dl__section">
          <span className="dl__label">{t('download.format')}</span>
          <div className="dl__formats">
            {FORMATS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={'dl__format' + (format === item.id ? ' is-active' : '')}
                onClick={() => pickFormat(item.id)}
                disabled={busy}
              >
                <strong>{item.id === 'original' ? (locale === 'ru' ? 'ОРИГ' : 'ORIG') : item.label}</strong>
                <span>{item.id === 'mp3' ? (locale === 'ru' ? 'универсально' : 'universal') : item.id === 'ogg' ? (locale === 'ru' ? 'меньше файл' : 'smaller') : item.id === 'wav' ? (locale === 'ru' ? 'без потерь' : 'lossless') : (locale === 'ru' ? 'как в источнике' : 'as source')}</span>
              </button>
            ))}
          </div>
        </div>

        {rates.length > 0 && (
          <div className="dl__section">
            <span className="dl__label">{t('download.quality')}</span>
            <div className="dl__rates">
              {rates.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={'dl__rate' + (bitrate === rate ? ' is-active' : '')}
                  onClick={() => setBitrate(rate)}
                  disabled={busy}
                >
                  {rate} <em>kbps</em>
                </button>
              ))}
            </div>
            {format === 'ogg' && <p className="dl__hint">{t('download.oggNote')}</p>}
          </div>
        )}
        {format === 'wav' && <p className="dl__hint">{t('download.wavLossless')}</p>}
        {format === 'original' && <p className="dl__hint">{t('download.originalHint')}</p>}

        <label className="dl__check">
          <input type="checkbox" checked={cover} onChange={(event) => setCover(event.target.checked)} disabled={busy} />
          <span>
            <strong>{t('download.cover')}</strong>
            <em>{t('download.coverHint')}</em>
          </span>
        </label>


        {track.source === 'youtube' && <p className="dl__hint dl__hint--warn">{locale === 'ru' ? 'YouTube отдаёт звук только в отдельном окне. Leafy сначала ищет полную копию на SoundCloud — если её нет, доступен только превью.' : 'YouTube only exposes audio in its own window. Leafy first looks for the full upload on SoundCloud; without it, only a preview is available.'}</p>}
        {preview && <p className="dl__hint dl__hint--warn">{t('download.preview')}</p>}
        {error && <p className="dl__error">{error}</p>}
        {done && <p className="dl__done">{done}</p>}

        {busy && (
          <div className="dl__progress" aria-live="polite">
            <div className="dl__progresshead"><span>{stageText}</span><span>{Math.round(progress * 100)}%</span></div>
            <div className="dl__bar"><i style={{ width: Math.max(2, Math.round(progress * 100)) + '%' }} /></div>
          </div>
        )}

        <div className="dl__actions">
          <button type="button" className="btn" onClick={close} disabled={busy}>{t('download.close')}</button>
          <button type="button" className="btn btn--primary" onClick={() => { void run() }} disabled={busy}>
            <IconDownload size={16} /> {busy ? t('download.working') : t('download.file')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
