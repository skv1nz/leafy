import type { Track } from '../data/types'

function normalize(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').trim()
}

export function scoreTrack(track: Track, query: string): number {
  const q = normalize(query)
  if (!q) return 0
  const title = normalize(track.title)
  const artist = normalize(track.artist)
  const album = normalize(track.album)
  const genre = normalize(track.genre)
  const tags = track.tags.map(normalize)
  let score = 0
  if (title === q) score += 100
  else if (title.startsWith(q)) score += 70
  else if (title.includes(q)) score += 50
  if (artist === q) score += 80
  else if (artist.includes(q)) score += 45
  if (album.includes(q)) score += 20
  if (genre.includes(q)) score += 35
  for (const tag of tags) {
    if (tag === q) score += 40
    else if (tag.includes(q)) score += 24
  }
  return score
}

export function searchTracks(tracks: Track[], query: string): Track[] {
  const q = query.trim()
  if (!q) return []
  return tracks
    .map((track) => ({ track, score: scoreTrack(track, q) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title))
    .map((entry) => entry.track)
}

export function similarTracks(track: Track, tracks: Track[], limit = 8): Track[] {
  const scored = tracks
    .filter((candidate) => candidate.id !== track.id)
    .map((candidate) => {
      let score = 0
      if (candidate.artist === track.artist) score += 34
      if (candidate.genre === track.genre) score += 26
      const shared = candidate.tags.filter((tag) => track.tags.includes(tag)).length
      score += shared * 9
      if (candidate.album === track.album) score += 6
      if (Math.abs(candidate.bpm - track.bpm) < 8) score += 5
      if (Math.abs(candidate.year - track.year) < 2) score += 2
      return { candidate, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => entry.candidate)
}

export function byArtistGenre(track: Track, tracks: Track[], limit = 8): Track[] {
  return tracks
    .filter((candidate) => candidate.id !== track.id && candidate.genre === track.genre)
    .sort((a, b) => b.monthlyListeners - a.monthlyListeners)
    .slice(0, limit)
}
