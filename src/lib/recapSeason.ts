/**
 * The year review is a seasonal event, not a permanent tab: it appears in December and stays
 * reachable through the first days of January, while that year's story is still fresh.
 */
export type RecapSeason = { open: boolean; year: number }

const JANUARY_GRACE_DAYS = 7

export function recapSeason(now: Date = new Date()): RecapSeason {
  const month = now.getMonth()
  const day = now.getDate()
  if (month === 11) return { open: true, year: now.getFullYear() }
  if (month === 0 && day <= JANUARY_GRACE_DAYS) return { open: true, year: now.getFullYear() - 1 }
  return { open: false, year: now.getFullYear() }
}
