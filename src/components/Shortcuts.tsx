import { useEffect, useRef } from 'react'
import { useStore } from '../state/store'
import type { TranslationKey } from '../i18n'

type Row = { keys: string[]; label: TranslationKey }

const ROWS: Row[] = [
  { keys: ['Space'], label: 'keys.play' },
  { keys: ['←', '→'], label: 'keys.seek' },
  { keys: ['↑', '↓'], label: 'keys.volume' },
  { keys: ['M'], label: 'keys.mute' },
  { keys: ['N', 'P', 'Shift + ← →'], label: 'keys.track' },
  { keys: ['[', ']'], label: 'keys.speed' },
  { keys: ['L'], label: 'keys.like' },
  { keys: ['F'], label: 'keys.fullscreen' },
  { keys: ['/'], label: 'keys.search' },
  { keys: ['1', '…', '9'], label: 'keys.views' },
  { keys: ['?'], label: 'keys.help' },
  { keys: ['Esc'], label: 'keys.close' },
]

export function Shortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useStore()
  const panelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    return () => previous?.focus?.()
  }, [open])

  if (!open) return null

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={t('keys.title')} onClick={onClose}>
      <div className="sheet__panel" ref={panelRef} tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        <div className="sheet__head">
          <h2>{t('keys.title')}</h2>
          <button type="button" className="iconbtn" onClick={onClose} aria-label={t('keys.close')}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <p className="sheet__hint">{t('keys.hint')}</p>
        <ul className="sheet__list">
          {ROWS.map((row) => (
            <li key={row.label} className="sheet__row">
              <span className="sheet__keys">
                {row.keys.map((key) => (
                  <kbd key={key} className="kbd">{key}</kbd>
                ))}
              </span>
              <span className="sheet__label">{t(row.label)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
