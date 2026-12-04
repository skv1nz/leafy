import { useEffect, useState } from 'react'
import { useStore } from '../state/store'
import { IconClose, IconSpark } from './Icons'

const SLOW_AFTER_MS = 4500
const AUTO_HIDE_MS = 14000

/**
 * YouTube opens its own window and can sit behind the API for several seconds. A quiet, dismissible
 * note explains the wait instead of leaving the player spinner without context. It only appears
 * after a genuine delay and disappears the moment playback starts.
 */
export function YouTubeNotice() {
  const { t, current, loading, youtubeVideo } = useStore()
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const slow = loading && current?.source === 'youtube' && !youtubeVideo && dismissed !== current.id

  useEffect(() => {
    setVisible(false)
    if (!slow || !current) return
    const show = window.setTimeout(() => setVisible(true), SLOW_AFTER_MS)
    const hide = window.setTimeout(() => setVisible(false), SLOW_AFTER_MS + AUTO_HIDE_MS)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(hide)
    }
  }, [slow, current?.id])

  if (!visible || !current) return null

  return (
    <div className="yt-notice" role="status" aria-live="polite">
      <span className="yt-notice__icon" aria-hidden="true"><IconSpark size={17} /></span>
      <div className="yt-notice__copy">
        <strong>{t('youtube.slowTitle')}</strong>
        <p>{t('youtube.slowBody')}</p>
      </div>
      <button
        type="button"
        className="yt-notice__close"
        onClick={() => { setVisible(false); setDismissed(current.id) }}
        aria-label={t('common.close')}
      >
        <IconClose size={15} />
      </button>
    </div>
  )
}
