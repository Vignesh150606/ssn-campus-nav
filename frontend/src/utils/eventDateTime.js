const dateFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export function formatEventDate(value) {
  if (!value) return 'Date to be announced'
  const date = new Date(value.slice(0, 10) + 'T00:00:00Z')
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date)
}

export function formatEventTime(value) {
  if (!value) return ''
  const match = /^(\d{1,2}):(\d{2})/.exec(value)
  if (!match) return value
  const hours = Number(match[1])
  return `${hours % 12 || 12}:${match[2]} ${hours < 12 ? 'AM' : 'PM'}`
}
