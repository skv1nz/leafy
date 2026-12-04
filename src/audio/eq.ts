export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

export type EqPreset = { id: string; label: { ru: string; en: string }; gains: number[] }

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: { ru: 'Ровно', en: 'Flat' }, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'warm', label: { ru: 'Тепло', en: 'Warm' }, gains: [4, 3, 2, 1, 0, -1, -1, 0, 1, 2] },
  { id: 'vinyl', label: { ru: 'Винил', en: 'Vinyl' }, gains: [2, 3, 2, 0, -1, -2, -2, 1, 2, 1] },
  { id: 'club', label: { ru: 'Клуб', en: 'Club' }, gains: [5, 4, 2, 0, -1, 0, 2, 3, 4, 4] },
  { id: 'vocal', label: { ru: 'Вокал', en: 'Vocal' }, gains: [-2, -1, 0, 2, 3, 3, 2, 1, 0, -1] },
  { id: 'bass', label: { ru: 'Низ', en: 'Low end' }, gains: [7, 6, 4, 2, 0, -1, -2, -2, 0, 1] },
  { id: 'night', label: { ru: 'Ночь', en: 'Night' }, gains: [1, 0, -2, -3, -1, 1, 2, 0, -3, -5] },
  { id: 'airy', label: { ru: 'Воздух', en: 'Air' }, gains: [-3, -2, -1, 0, 1, 2, 3, 4, 5, 5] },
]

export const EQ_RANGE = 12
