// Seeks come from many controls (progress bar, lyric lines, keyboard, tray) but they all land
// in the store. A single event lets the lyric clock resync immediately without subscribing the
// whole player to a four-times-a-second position update.
export const SEEK_EVENT = 'leafy:seek'

export function announceSeek(): void {
  window.dispatchEvent(new Event(SEEK_EVENT))
}
