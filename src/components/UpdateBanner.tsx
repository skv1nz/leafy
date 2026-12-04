import { useEffect, useState } from 'react'
import { useStore } from '../state/store'
import type { UpdateStatus } from '../lib/net'

const SNOOZE_KEY = 'leefy.update.snooze.v1'
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000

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
 * A release is easy to miss when the app already runs. The banner checks quietly after the
 * first paint and stays out of the way until a newer build exists; dismissing it snoozes the
 * same version for three days instead of hiding every future release forever.
 */
export function UpdateBanner() {
  const { t } = useStore()
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    const bridge = window.leefy?.updateCheck
    if (!bridge) return
    let alive = true
    const check = () => {
      void bridge(false).then((result) => {
        if (!alive || !result || !result.available) return
        setUpdate(result)
        setHidden(snoozed(result.latestVersion || ''))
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

  if (!update || !update.available || hidden) return null
  const version = update.latestVersion || ''
  const target = update.downloadUrl || update.url || ''
  const dismiss = () => {
    snooze(version)
    setHidden(true)
  }
  const install = () => {
    if (target) void window.leefy?.openExternal?.(target)
    snooze(version, 24 * 60 * 60 * 1000)
    setHidden(true)
  }

  return (
    <aside className="update-banner" role="status" aria-live="polite">
      <span className="update-banner__spark" aria-hidden="true" />
      <div className="update-banner__text">
        <strong>{t('update.available', { version })}</strong>
        <span>{t('update.hint')}</span>
      </div>
      <div className="update-banner__actions">
        {update.url && update.downloadUrl && (
          <button className="textbtn update-banner__release" onClick={() => void window.leefy?.openExternal?.(update.url as string)}>{t('update.release')}</button>
        )}
        {target && <button className="btn btn--primary" onClick={install}>{t('update.action', { version })}</button>}
        <button className="update-banner__close" onClick={dismiss} aria-label={t('update.later')} title={t('update.later')}>×</button>
      </div>
    </aside>
  )
}
