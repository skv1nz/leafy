export type SourceId = 'leefy' | 'spotify' | 'soundcloud' | 'yandex' | 'itunes' | 'youtube'

export type StreamStats = Record<SourceId, number>

export type Track = {
  id: string
  title: string
  artist: string
  /** The artist a profile click should open when the source knows the main act. */
  mainArtist?: string
  /** A platform-confirmed release (SoundCloud publisher metadata), not a repost or a cover. */
  official?: boolean
  album: string
  genre: string
  tags: string[]
  source: SourceId
  seed: string
  duration: number
  year: number
  bpm: number
  streams: Partial<StreamStats>
  monthlyListeners: number
  /** ISO date from the platform, when the source reports one. */
  releaseDate?: string
  previewUrl?: string
  /** A short platform preview kept only as a last resort, when the full stream refuses to play. */
  fallbackUrl?: string
  hls?: boolean
  /** SoundCloud id of the same recording, when another platform won the merge. */
  cloudId?: string
  artworkUrl?: string
  externalUrl?: string
  origin?: string
  /** The artist the source attached the recording to, or similar artists it lists. */
  relatedArtists?: string[]
  /** Free text the source attaches to a recording (artist tags, playlist titles, ...). */
  descriptors?: string[]
}

export type LyricLine = { time: number; text: string }

export type Playlist = {
  id: string
  name: string
  trackIds: string[]
  createdAt: number
  /** Keep the playlist looping: sets repeat to "all" while it plays. */
  repeat?: boolean
 /** Data URL of a user-uploaded cover; empty means the four-track mosaic. */
 cover?: string
}

export const SOURCE_META: Record<SourceId, { label: string; color: string }> = {
  leefy: { label: 'Leafy Lab', color: '#7fd8a6' },
  spotify: { label: 'Spotify', color: '#3ddc84' },
  soundcloud: { label: 'SoundCloud', color: '#ff7043' },
  yandex: { label: 'Яндекс Музыка', color: '#ffcc00' },
  itunes: { label: 'iTunes', color: '#c47bff' },
  youtube: { label: 'YouTube Music', color: '#ff4d4d' },
}
