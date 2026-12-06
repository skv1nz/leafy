import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import type { UpdateStatus } from '../lib/net'

const SNOOZE_KEY = 'leefy.update.snooze.v1'
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000

type Phase =
  | { kind: 'idle'; percent: number }
  | { kind: 'downloading'; percent: number }
  | { kind: 'ready'; percent: number }
  | { kind: 'installing'; percent: number }
  | { kind: 'error'; percent: number; error?: string }

function snoozed(version: string): boolean {
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZE_KEY) || 'null') as { version?: string; until?: number } | null
    return Boolean(raw && raw.version === version && Number(raw.until) > Date.now())
  } catch {
    return false
  }
}

function snooze(version: string, ms = SNOOZE_MS) {
  try {
    localStorage.setItem(SNOOZE_KEY, JSON.stringify({ version, until: Date.now() + ms }))
  } catch {
    // A full storage quota must not turn an update notice into a crash.
  }
}

/**
 * A release is easy to miss when the app already runs. The banner checks the Leefy site
 * quietly, downloads the app payload in the background, and only asks for a restart when the
 * update is already on disk. Nothing here opens a browser.
 */
export function UpdateBanner() {
  const { t } = useStore()
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [hidden, setHidden] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle', percent: 0 })
  const started = useRef('')

  useEffect(() => {
    const bridge = window.leefy?.updateCheck
    if (!bridge) return
    let alive = true
    const check = () => {
      void bridge(false).then((result) => {
        if (!alive || !result || !result.available) return
        setUpdate(result)
        setHidden(snoozed(result.latestVersion || ''))
        setPhase(result.ready ? { kind: 'ready', percent: 100 } : { kind: 'idle', percent: 0 })
      }).catch(() => undefined)
    }
    const first = window.setTimeout(check, 4000)
    const later = window.setInterval(check, 6 * 60 * 60 * 1000)
    return () => {
      alive = false
      window.clearTimeout(first)
      window.clearInterval(later)
    }
  }, [])

  useEffect(() => {
    const off = window.leefy?.onUpdateProgress?.((progress) => {
      if (progress.phase === 'download') {
        setPhase({ kind: 'downloading', percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)) })
      } else if (progress.phase === 'extract') {
        setPhase({ kind: 'downloading', percent: 100 })
      } else if (progress.phase === 'ready') {
        setPhase({ kind: 'ready', percent: 100 })
      } else if (progress.phase === 'error') {
        setPhase({ kind: 'error', percent: 0, error: progress.error })
      }
    })
    return () => { if (off) off() }
  }, [])

  useEffect(() => {
    if (!update?.available) return
    if (update.ready) {
      setPhase({ kind: 'ready', percent: 100 })
      return
    }
    const bridge = window.leefy?.updateDownload
    if (!bridge) return
    if (started.current === update.latestVersion) return
    started.current = update.latestVersion || 'update'
    setPhase({ kind: 'downloading', percent: 0 })
    void bridge().then((result) => {
      if (!result.ok) {
        started.current = ''
        setPhase({ kind: 'error', percent: 0, error: result.error })
        return
      }
      if (result.ready) setPhase({ kind: 'ready', percent: 100 })
    }).catch((error: unknown) => {
      started.current = ''
      setPhase({ kind: 'error', percent: 0, error: error instanceof Error ? error.message : String(error) })
    })
  }, [update?.available, update?.latestVersion, update?.ready])

  if (!update || !update.available || hidden) return null
  const version = update.latestVersion || ''

  const dismiss = () => {
    snooze(version)
    setHidden(true)
  }

  const retry = () => {
    const bridge = window.leefy?.updateDownload
    if (!bridge) return
    started.current = version || 'update'
    setPhase({ kind: 'downloading', percent: 0 })
    void bridge().then((result) => {
      if (!result.ok) {
        started.current = ''
        setPhase({ kind: 'error', percent: 0, error: result.error })
      } else if (result.ready) {
        setPhase({ kind: 'ready', percent: 100 })
      }
    }).catch((error: unknown) => {
      started.current = ''
      setPhase({ kind: 'error', percent: 0, error: error instanceof Error ? error.message : String(error) })
    })
  }

  const restart = () => {
    const bridge = window.leefy?.updateInstall
    if (!bridge) return
    setPhase({ kind: 'installing', percent: 100 })
    void bridge(true).then((result) => {
      if (!result.ok) setPhase({ kind: 'error', percent: 0, error: result.error })
    }).catch((error: unknown) => {
      setPhase({ kind: 'error', percent: 0, error: error instanceof Error ? error.message : String(error) })
    })
  }

  const title = phase.kind === 'ready' || phase.kind === 'installing'
    ? t('update.ready', { version })
    : phase.kind === 'downloading'
      ? t('update.downloading', { version, percent: phase.percent })
      : phase.kind === 'error'
        ? t('update.failed')
        : t('update.available', { version })
  const hint = phase.kind === 'ready'
    ? t('update.readyHint')
    : phase.kind === 'installing'
      ? t('update.installing')
      : phase.kind === 'error'
        ? t('update.failedHint')
        : t('update.hint')

  return (
    <aside className="update-banner" role="status" aria-live="polite">
      <span className="update-banner__spark" aria-hidden="true" />
      <div className="update-banner__text">
        <strong>{title}</strong>
        <span>{hint}</span>
      </div>
      <div className="update-banner__actions">
        {(phase.kind === 'ready') && (
          <button className="btn btn--primary" onClick={restart}>{t('update.restart')}</button>
        )}
        {phase.kind === 'error' && (
          <button className="btn btn--primary" onClick={retry}>{t('update.retry')}</button>
        )}
        {phase.kind === 'idle' && (
          <button className="btn btn--primary" onClick={retry}>{t('update.action', { version })}</button>
        )}
        <button className="update-banner__close" onClick={dismiss} aria-label={t('update.later')} title={t('update.later')}>×</button>
      </div>
    </aside>
  )
}
