export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}


export function formatSpan(seconds: number, locale: 'ru' | 'en'): string {
const totalMinutes = Math.max(0, Math.round(seconds / 60))
if (totalMinutes < 1) return locale === 'ru' ? 'меньше минуты' : 'under a minute'
const hours = Math.floor(totalMinutes / 60)
const minutes = totalMinutes % 60
if (hours > 0) {
if (minutes === 0) return locale === 'ru' ? `${hours} ч` : `${hours} hr`
return locale === 'ru' ? `${hours} ч ${minutes} мин` : `${hours} hr ${minutes} min`
}
return `${minutes} ${locale === 'ru' ? 'мин' : 'min'}`
}

export function formatCount(value: number, locale: 'ru' | 'en'): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`
  return new Intl.NumberFormat(locale === 'ru' ? 'ru-RU' : 'en-US').format(value)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
