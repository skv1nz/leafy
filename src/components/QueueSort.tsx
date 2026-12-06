import type { QueueSort as QueueSortMode } from '../state/store'
import { IconSort } from './Icons'

type Props = {
  disabled: boolean
  hint: string
  label: string
  options: Record<QueueSortMode, string>
  onSort: (mode: QueueSortMode) => void
  wide?: boolean
}

const MODES: QueueSortMode[] = ['title', 'artist', 'duration']

export function QueueSort({ disabled, hint, label, options, onSort, wide = false }: Props) {
  return (
    <label className={`queue-sort${wide ? ' queue-sort--wide' : ''}${disabled ? ' is-disabled' : ''}`} title={hint}>
      <IconSort size={15} />
      <select
        aria-label={label}
        disabled={disabled}
        defaultValue=""
        onChange={(event) => {
          const mode = event.currentTarget.value as QueueSortMode
          event.currentTarget.value = ''
          if (mode) onSort(mode)
        }}
      >
        <option value="" disabled>{label}</option>
        {MODES.map((mode) => <option key={mode} value={mode}>{options[mode]}</option>)}
      </select>
    </label>
  )
}
