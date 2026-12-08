import type { TranslationKey } from '../i18n'
import { useStore } from '../state/store'
import type { ArtScale } from '../state/store'

const OPTIONS: { value: ArtScale; label: TranslationKey; box: number }[] = [
  { value: 'compact', label: 'library.artCompact', box: 8 },
  { value: 'cozy', label: 'library.artCozy', box: 11.5 },
  { value: 'large', label: 'library.artLarge', box: 15 },
]

/** Three cover sizes, one click apart: lists and playlist cards follow immediately. */
export function ArtScaleControl({ className = '' }: { className?: string }) {
  const { artScale, setArtScale, t } = useStore()
  return (
    <div className={`artsize ${className}`.trim()} role="group" aria-label={t('library.artScale')} title={t('library.artScale')}>
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="artsize__btn"
          aria-pressed={artScale === option.value}
          aria-label={t(option.label)}
          title={t(option.label)}
          onClick={() => setArtScale(option.value)}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
            <rect x={(18 - option.box) / 2} y={(18 - option.box) / 2} width={option.box} height={option.box} rx="3" fill="currentColor" />
          </svg>
        </button>
      ))}
    </div>
  )
}