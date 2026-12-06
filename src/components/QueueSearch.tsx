import { IconClose, IconSearch } from './Icons'

type Props = {
  value: string
  onChange: (value: string) => void
  shown: number
  total: number
  label: string
  placeholder: string
  clearLabel: string
  /** The cinema panel has more room, so it can use a wider field. */
  wide?: boolean
}

export function QueueSearch({ value, onChange, shown, total, label, placeholder, clearLabel, wide = false }: Props) {
  const active = value.trim().length > 0
  return (
    <div className={`queue-search${wide ? ' queue-search--wide' : ''}${active ? ' is-active' : ''}`} role="search">
      <IconSearch size={14} />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !active) return
          event.preventDefault()
          event.stopPropagation()
          onChange('')
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
      />
      {active ? (
        <>
          <span className="queue-search__count" aria-live="polite">{shown} / {total}</span>
          <button
            type="button"
            className="queue-search__clear"
            onClick={() => onChange('')}
            aria-label={clearLabel}
            title={clearLabel}
          >
            <IconClose size={12} />
          </button>
        </>
      ) : null}
    </div>
  )
}
