import type { GenreKey } from '../data/genres'
import type { Track } from '../data/types'

// YouTube, SoundCloud and iTunes hand out songs without a usable genre: the first two say
// "pop" for everything and the third maps album titles. Treating that placeholder as a real
// genre was what made the wave look random - every unknown row landed in the same bucket and
// the mixes stopped following the listener. This module guesses a genre from the text the
// platform does provide (artist, album, tags), and reports how much it trusts the answer.

type Rule = { genre: GenreKey; pattern: RegExp }

// Latin keywords first: they are unambiguous. Order matters where two scenes overlap
// ("pop punk" is closer to indie than to pop).
const LATIN_RULES: Rule[] = [
  { genre: 'shoegaze', pattern: /shoegaz|slowdive|ride\b|my bloody valentine|cocteau/i },
  { genre: 'dnb', pattern: /drum\s*(?:and|&|n)\s*bass|\bdnb\b|jungle|liquid funk|neurofunk|breakcore|liquicity|hospital records|monstercat\s*uncaged/i },
  { genre: 'techno', pattern: /techno|schranz|hardstyle|industrial|rave\b|acid house|berlin/i },
  { genre: 'house', pattern: /deep house|tech house|house\b|garage|disco house|edm\b|afro house/i },
  { genre: 'breaks', pattern: /breaks\b|big beat|breakbeat|uk bass|dnb breaks/i },
  { genre: 'jazzhop', pattern: /jazz\s*hop|jazzy|nu\s*jazz|chillhop|jazz\b|bossa|swing/i },
  { genre: 'hiphop', pattern: /hip[-\s]?hop|rap\b|trap\b|drill\b|boom bap|grime|phonk|рэп|хип-?хоп/i },
  { genre: 'lofi', pattern: /lo-?fi|chillhop|study beats|sleep\b/i },
  { genre: 'ambient', pattern: /ambient|drone\b|new age|meditation|soundscape|field recording|эмбиент/i },
  { genre: 'synthwave', pattern: /synthwave|synth\s*pop|retrowave|outrun|darksynth|vaporwave|chillwave/i },
  { genre: 'indie', pattern: /indie|alt(?:ernative)?\s*(?:rock|pop)|bedroom|twee|jangle|garage rock|фолк-?рок/i },
  { genre: 'dreampop', pattern: /dream\s*pop|dreamy|ethereal|cocteau|chillpop|дрим/i },
  { genre: 'downtempo', pattern: /downtempo|trip[-\s]?hop|chillout|chill\b|balearic|dub\b|electronic(?:a)?\b/i },
]

const CYRILLIC_RULES: Rule[] = [
  { genre: 'hiphop', pattern: /рэп|хип-?хоп|битмейк|рэпер|фонк/i },
  { genre: 'dnb', pattern: /драм-?н-?бейс|брейкбит|джангл/i },
  { genre: 'techno', pattern: /техно|рейв|электрон(?:ика|ная)/i },
  { genre: 'house', pattern: /хаус|диско|танцевальн/i },
  { genre: 'shoegaze', pattern: /шугейз/i },
  { genre: 'indie', pattern: /инди|альтернатив|рок\b/i },
  { genre: 'ambient', pattern: /эмбиент|эйс|спокойн/i },
]

// An album or an artist often names its own scene. These are the artists whose catalogue is
// large enough that a text hit really means the genre, not one song with a coincidental name.
const ARTIST_HINTS = new Map<string, GenreKey>([
  ['aphex twin', 'ambient'], ['brian eno', 'ambient'], ['boards of canada', 'downtempo'],
  ['bonobo', 'downtempo'], ['four tet', 'downtempo'], ['tycho', 'ambient'], ['nujabes', 'jazzhop'],
  ['deadmau5', 'techno'], ['charlotte de witte', 'techno'], ['amelie lens', 'techno'],
  ['claptone', 'house'], ['peggy gou', 'house'], ['disclosure', 'house'],
  ['noisia', 'dnb'], ['chase & status', 'dnb'], ['sub focus', 'dnb'], ['wilkinson', 'dnb'],
  ['the chemical brothers', 'breaks'], ['the prodigy', 'breaks'],
  ['slowdive', 'shoegaze'], ['cocteau twins', 'dreampop'], ['beach house', 'dreampop'],
  ['moderat', 'downtempo'], ['purity ring', 'dreampop'],
])

export type GenreGuess = { genre: GenreKey; confident: boolean }

function matchRules(rules: Rule[], text: string): GenreKey | undefined {
  for (const rule of rules) if (rule.pattern.test(text)) return rule.genre
  return undefined
}

/**
 * Best-effort genre for a row whose platform does not report one. `confident` is false when the
 * answer is only a range, which keeps such a row from defining the wave.
 */
export function guessGenre(track: Track): GenreGuess {
  const tags = (track.tags ?? []).filter((tag) => tag.length > 2)
  // The tag list is written by the platform and is the strongest hint next to the genre itself.
  const tagHit = matchRules(LATIN_RULES, tags.join(' ')) ?? matchRules(CYRILLIC_RULES, tags.join(' '))
  if (tagHit) return { genre: tagHit, confident: true }
  const artistKey = (track.mainArtist ?? track.artist).toLowerCase().trim()
  const artistHit = ARTIST_HINTS.get(artistKey)
  if (artistHit) return { genre: artistHit, confident: true }
  const text = [track.artist, track.album, track.title, ...(track.descriptors ?? [])].filter(Boolean).join(' ')
  const latin = matchRules(LATIN_RULES, text)
  if (latin) return { genre: latin, confident: true }
  const cyrillic = matchRules(CYRILLIC_RULES, text)
  if (cyrillic) return { genre: cyrillic, confident: true }
  return { genre: (track.genre as GenreKey) || 'indie', confident: false }
}

/** Rows whose platform reported a real genre can be trusted as-is. */
export function hasRealGenre(track: Track): boolean {
  if (!track.genre) return false
  if (track.source === 'leefy' || track.source === 'spotify') return true
  if (track.source === 'yandex') return true
  if (track.source === 'itunes') return track.genre !== 'pop'
  // YouTube always says "pop" and SoundCloud copies the uploader's tag list into tags, which
  // the guesser reads instead.
  return false
}
