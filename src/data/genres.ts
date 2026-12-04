export type GenreKey =
  | 'downtempo'
  | 'dreampop'
  | 'ambient'
  | 'lofi'
  | 'synthwave'
  | 'indie'
  | 'hiphop'
  | 'house'
  | 'shoegaze'
  | 'jazzhop'
  | 'breaks'
  | 'dnb'
  | 'techno'

export const GENRE_LABELS: Record<GenreKey, { ru: string; en: string }> = {
  downtempo: { ru: 'Даунтемпо', en: 'Downtempo' },
  dreampop: { ru: 'Дрим-поп', en: 'Dream pop' },
  ambient: { ru: 'Эмбиент', en: 'Ambient' },
  lofi: { ru: 'Лоу-фай', en: 'Lo-fi' },
  synthwave: { ru: 'Синтвейв', en: 'Synthwave' },
  indie: { ru: 'Инди', en: 'Indie' },
  hiphop: { ru: 'Хип-хоп', en: 'Hip-hop' },
  house: { ru: 'Хаус', en: 'House' },
  shoegaze: { ru: 'Шугейз', en: 'Shoegaze' },
  jazzhop: { ru: 'Джаз-хоп', en: 'Jazz hop' },
  breaks: { ru: 'Брейкс', en: 'Breaks' },
  dnb: { ru: 'Драм-н-бейс', en: 'Drum & bass' },
  techno: { ru: 'Техно', en: 'Techno' },
}

export const GENRES: GenreKey[] = [
  'downtempo', 'dreampop', 'ambient', 'lofi', 'synthwave', 'indie', 'hiphop',
  'house', 'shoegaze', 'jazzhop', 'breaks', 'dnb', 'techno',
]
