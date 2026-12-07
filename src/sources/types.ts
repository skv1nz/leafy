import type { Credentials } from '../state/store'
import type { SourceId, Track } from '../data/types'

export type SourcePage = {
  tracks: Track[]
  /** Cursor for the next page; null/undefined means the source is exhausted. */
  next?: string | number | null
}

export type SourceAdapter = {
  id: SourceId
  label: string
  color: string
  hint?: { ru: string; en: string }
  needsKey: boolean
  search: (query: string, credentials: Credentials) => Promise<Track[]>
  more?: (query: string, credentials: Credentials, cursor: string | number) => Promise<SourcePage>
}

export type SourceSearchResult = {
  tracks: Track[]
  // "slow": still loading when the caller's time budget ran out; its rows come later.
  status: Record<string, 'ok' | 'fail' | 'skipped' | 'slow'>
  errors: Array<{ source: string; message: string }>
  cursors?: Record<string, string | number>
}
