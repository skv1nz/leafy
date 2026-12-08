import type { Track } from '../data/types'

export const DOWNLOAD_EVENT = 'leafy:download'

/** One tiny bus keeps the memoised track rows from subscribing to a global download state. */
export function openDownload(track: Track): void {
  window.dispatchEvent(new CustomEvent<Track>(DOWNLOAD_EVENT, { detail: track }))
}
