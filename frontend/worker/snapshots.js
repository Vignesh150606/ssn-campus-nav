import baselineClosures from '../public/data/closures.json' with { type: 'json' }
import { scheduleOffId, scheduleQuery, serializeEvent } from './events.js'
import { json, rows, stmt } from './http.js'

export const isoDay = date => new Date(date).toISOString().slice(0, 10)
export const publicMenuSince = () => isoDay(Date.now() - 86400000)

function currentClosures(overrides) {
  const byId = new Map(overrides.map(row => [row.id, Boolean(row.closed)]))
  return baselineClosures.map(item => ({ ...item, closed: byId.get(item.id) ?? item.closed }))
}

export const closureExists = id => baselineClosures.some(row => row.id === id)

export async function getClosures(db) {
  return currentClosures(await rows(db, 'SELECT id,closed FROM closures'))
}

export const isScheduleOff = closureRows => closureRows.some(row => row.id === scheduleOffId && Boolean(row.closed))

export async function scheduleEnabled(db) {
  return !isScheduleOff(await rows(db, 'SELECT id,closed FROM closures'))
}

export async function publicData(db) {
  const since = publicMenuSince()
  // All four views get the same committed version and consistent data.
  const [state, eventRows, closed, menuRows] = await db.batch([
    stmt(db, 'SELECT version FROM snapshot_state WHERE id=1'),
    stmt(db, scheduleQuery),
    stmt(db, 'SELECT id,closed FROM closures'),
    stmt(db, 'SELECT data FROM menus WHERE date>=? ORDER BY date', since),
  ])
  // The midnight floor must never equal a stored version: a write in the first
  // second after 00:00 UTC stores exactly that value, and two different bodies
  // would share one version and ETag.
  const midnight = Date.parse(isoDay(Date.now()))
  const stored = state.results[0].version
  const version = stored === midnight ? midnight + 1 : Math.max(stored, midnight)
  const wrap = (data, meta = {}) => ({ schema: 1, version, updated_at: new Date(version).toISOString(), meta, data })
  const schedule = eventRows.results.map(row => serializeEvent(row))
  const menus = Object.create(null)
  for (const row of menuRows.results) {
    const item = JSON.parse(row.data)
    ;(menus[item.venue_id] ??= {})[item.date] = item
  }
  const posters = schedule.filter(row => row.poster_url || row.photo_urls?.length)
    .map(row => ({ event_id: row.id, poster_url: row.poster_url || '', photo_urls: row.photo_urls || [] }))
  return {
    schedule: wrap(schedule, { qr_ids: schedule.map(row => row.id), ...(isScheduleOff(closed.results) && { off: true }) }),
    closures: wrap(currentClosures(closed.results)),
    menus: wrap(menus, { date_from: since, future_complete: true }),
    posters: wrap(posters),
  }
}

export async function snapshotResponse(request, db, ctx) {
  const url = new URL(request.url)
  url.pathname = '/snapshots/campus.json'
  url.search = ''
  const key = new Request(url)
  let response = await globalThis.caches?.default?.match(key)
  if (!response) {
    const data = await publicData(db)
    response = json(data, 200, { 'Cache-Control': 'public, max-age=60', ETag: `"${data.schedule.version}"`,
      'X-Campus-Cached-At': new Date().toUTCString() })
    if (globalThis.caches?.default) ctx.waitUntil(caches.default.put(key, response.clone()).catch(() => {}))
  }
  const headers = new Headers(response.headers)
  const storedAt = Date.parse(headers.get('X-Campus-Cached-At'))
  if (Number.isFinite(storedAt)) headers.set('Age', String(Math.max(0, Math.floor((Date.now() - storedAt) / 1000))))
  headers.delete('X-Campus-Cached-At')
  const tag = headers.get('ETag')?.replace(/^W\//, '')
  const validators = (request.headers.get('If-None-Match') || '').split(',')
  if (validators.some(value => {
    const candidate = value.trim().replace(/^W\//, '')
    return candidate === '*' || (tag && candidate === tag)
  })) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(response.body, { headers })
}
