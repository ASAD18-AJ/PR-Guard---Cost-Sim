export const count = (value: number) => new Intl.NumberFormat('en-US').format(value)
export const currency = (value: number | string, options: Intl.NumberFormatOptions = {}) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', ...options }).format(Number(value))

export function costDelta(value: string) {
  const number = Number(value)
  return number === 0 ? '$0.00' : currency(number, { signDisplay: 'always' })
}

export function dayLabel(value: string) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value))
}

const repositoryDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
export const dateLabel = (value: string) => repositoryDate.format(new Date(value))

export function relativeTime(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60_000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return minutes + 'm ago'
  if (minutes < 1_440) return Math.floor(minutes / 60) + 'h ago'
  return Math.floor(minutes / 1_440) + 'd ago'
}

export const shortRepo = (fullName: string) => fullName.split('/').at(-1) || fullName
export const riskBand = (score: number) => score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low'
