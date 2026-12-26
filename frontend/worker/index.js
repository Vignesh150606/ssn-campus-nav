import qrcode from 'qrcode-generator'
import graph from '../public/data/graph.json' with { type: 'json' }
import { routeBetweenLocations, routeFromPoint } from '../src/offline/offlineRouter.js'
import { searchCampusLocations } from '../src/routing/searchLocations.js'
import { account, audit, authenticate, festAdmins, login, logout, onlySuper } from './auth.js'
import { adminEvents, getEvent, getPublicEvent, requireOwner, scheduleQuery, serializeEvent, scheduleOffId, venues } from './events.js'
import { HttpError, fail, first, json, rows, stmt } from './http.js'
import { adminMenu, eventImages, publicImageNotFound, serveMedia, serveMenu } from './media.js'
import { analyticsSummary, recordAnalytics } from './activity.js'
import { closureExists, getClosures, isoDay, publicData, scheduleEnabled, snapshotResponse } from './snapshots.js'

const locations = [...venues.values()]

function coordinate(url, key, bound) {
  const value = url.searchParams.get(key)
  if (!value?.trim() || !Number.isFinite(Number(value)) || Math.abs(Number(value)) > bound) fail(422, `Invalid ${key}.`)
  return Number(value)
}

async function route(url, db) {
  const to = url.searchParams.get('to_id')
  if (!venues.has(to)) fail(404, 'Destination not found.')
  const from = url.searchParams.get('from_id')
  const live = url.searchParams.has('from_lat') || url.searchParams.has('from_lng')
  const lat = live ? coordinate(url, 'from_lat', 90) : null
  const lng = live ? coordinate(url, 'from_lng', 180) : null
  if (!live && !venues.has(from)) fail(404, 'Starting location not found.')
  const segs = await getClosures(db)
  try {
    if (live) {
      const accuracy = Number(url.searchParams.get('accuracy'))
      return json(routeFromPoint(graph, segs, venues, lat, lng, to, {
        accuracyM: accuracy > 0 && Number.isFinite(accuracy) ? accuracy : null,
        preferNodeId: url.searchParams.get('prefer_node'),
      }))
    }
    return json(routeBetweenLocations(graph, segs, venues, from, to))
  } catch (error) { fail(404, error.message) }
}

function eventQR(url, id, cacheControl) {
  const qr = qrcode(0, 'M')
  qr.addData(new URL('/event/' + encodeURIComponent(id), url.origin).href)
  qr.make()
  return new Response(qr.createSvgTag({ cellSize: 5, margin: 20, scalable: true }), {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
  })
}

/** Asks Cloudflare to rebuild the site; the build collects the approved data. */
async function startSiteUpdate(hook) {
  // The address is a credential: never return or log it.
  const response = await fetch(hook, { method: 'POST', signal: AbortSignal.timeout(10000) }).catch(() => null)
  if (!response?.ok) fail(502, 'The site update could not start.')
}

async function adminAPI(request, url, env, parts, ctx) {
  const db = env.DB
  const [, , kind, id, action, extra] = parts
  const method = request.method
  if (kind === 'login' && !id && method === 'POST') return login(request, db)
  const admin = await authenticate(request, db)
  if (kind === 'logout' && !id && method === 'POST') return logout(request, db)
  if (kind === 'events') {
    if (action === 'images') return eventImages(request, url, db, admin, id, extra)
    if (id && action === 'qr' && !extra && method === 'GET') {
      requireOwner(await getEvent(db, id), admin)
      return eventQR(url, id, 'private, no-store')
    }
    return adminEvents(request, url, db, admin, id, action)
  }
  if (kind === 'account' && method === 'PATCH') return account(request, db, admin)
  if (kind === 'fest-admins') return festAdmins(request, db, admin, id, action)
  onlySuper(admin)
  if (kind === 'snapshots' && id === 'publish' && method === 'POST') {
    await db.batch([
      stmt(db, 'UPDATE snapshot_state SET version=max(version+1,?) WHERE id=1', Date.now()),
      audit(db, admin, 'publish', 'snapshot', 'public'),
    ])
    if (globalThis.caches?.default) ctx.waitUntil(caches.default.delete(new URL('/snapshots/campus.json', url)).catch(() => {}))
    if (env.PUBLISH_HOOK_URL) await startSiteUpdate(env.PUBLISH_HOOK_URL)
    // The console waits until the live site carries this version.
    const { version } = await first(db, 'SELECT version FROM snapshot_state WHERE id=1')
    return json({ message: 'Public data published.', updating: Boolean(env.PUBLISH_HOOK_URL), version })
  }
  if (kind === 'snapshots' && id === 'status' && method === 'GET') {
    return json({ ...await first(db, 'SELECT version FROM snapshot_state WHERE id=1'), schedule_enabled: await scheduleEnabled(db) })
  }
  if (kind === 'schedule' && ['on', 'off'].includes(id) && !action && method === 'PATCH') {
    await db.batch([
      stmt(db, `INSERT INTO closures VALUES (?,?) ON CONFLICT(id) DO UPDATE SET closed=excluded.closed`, scheduleOffId, Number(id === 'off')),
      audit(db, admin, `schedule_${id}`, 'site', 'schedule'),
    ])
    return json({ schedule_enabled: id === 'on', message: `Schedule switched ${id}. Publish public data to send it to visitors.` })
  }
  if (kind === 'road-segments' && ['open', 'close'].includes(action) && method === 'PATCH') {
    if (!closureExists(id)) fail(404, 'Road segment not found.')
    await db.batch([
      stmt(db, `INSERT INTO closures VALUES (?,?) ON CONFLICT(id) DO UPDATE SET closed=excluded.closed`, id, Number(action === 'close')),
      audit(db, admin, `road_${action}`, 'road', id),
    ])
    return json({ id, closed: action === 'close', message: 'Road status updated.' })
  }
  if (kind === 'locations' && action === 'menu') return adminMenu(request, url, db, admin, id)
  if (kind === 'audit-log' && method === 'GET') {
    const count = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || 200))
    return json((await rows(db, 'SELECT * FROM audit ORDER BY id DESC LIMIT ?', count))
      .map(row => ({ ...row, details: JSON.parse(row.details) })))
  }
  if (kind === 'analytics' && id === 'summary' && method === 'GET') return analyticsSummary(db, url, admin)
  fail(404, 'Endpoint not found.')
}

async function dispatch(request, env, ctx) {
  const url = new URL(request.url)
  const db = env.DB
  const parts = url.pathname.split('/').slice(1).map(decodeURIComponent)
  const [root, kind, id, action] = parts
  if (root === 'api' && kind === 'admin') {
    if (request.headers.has('Origin') && request.headers.get('Origin') !== url.origin) fail(403, 'Cross-site admin requests are disabled.')
    return adminAPI(request, url, env, parts, ctx)
  }
  if (request.method === 'POST' && url.pathname === '/api/analytics/events') {
    if (env.ANALYTICS_ENABLED !== 'true') return json({ accepted: 0 })
    return recordAnalytics(request, db)
  }
  if (request.method !== 'GET') {
    if (request.method === 'POST' && url.pathname === '/api/feedback') fail(404, 'Endpoint not found.')
    fail(405, 'Method not allowed.')
  }
  if (root === 'media' && kind && !id) return serveMedia(db, kind)
  if (root === 'snapshots' && kind === 'campus.json' && !id) return snapshotResponse(request, db, ctx)
  if (root !== 'api') fail(404, 'Endpoint not found.')
  if (kind === 'health' && !id) {
    await first(db, 'SELECT version FROM snapshot_state WHERE id=1')
    return json({ status: 'ok' })
  }
  if (kind === 'graph' && !id) return json(graph)
  if (kind === 'route' && !id) return route(url, db)
  if (kind === 'road-segments' && !id) return json(await getClosures(db))
  if (kind === 'locations') {
    if (!id) {
      const category = url.searchParams.get('category')
      return json(category ? locations.filter(l => l.category === category.toLowerCase()) : locations)
    }
    if (id === 'search' && !action) return json(searchCampusLocations(locations, (url.searchParams.get('q') || '').slice(0, 100)))
    if (action === 'menu') return serveMenu(db, id, url.searchParams.get('date') || isoDay(Date.now()))
    if (!venues.has(id) || action) fail(404, 'Location not found.')
    return json(venues.get(id))
  }
  if (kind === 'events') {
    if (!id) {
      const fest = url.searchParams.get('fest')
      const date = url.searchParams.get('date')
      return json((await rows(db, scheduleQuery)).map(row => serializeEvent(row))
        .filter(row => (!fest || row.fest.toLowerCase() === fest.toLowerCase()) && (!date || row.date === date)))
    }
    if (action === 'qr') {
      const row = await getPublicEvent(db, id)
      return row ? eventQR(url, id, 'public, max-age=60') : publicImageNotFound()
    }
    if (action) fail(404, 'Event not found.')
    const row = await getPublicEvent(db, id)
    if (!row) fail(404, 'Event not found.')
    return json(serializeEvent(row))
  }
  if (url.pathname === '/api/public-data') return json(await publicData(db))
  fail(404, 'Endpoint not found.')
}

export default {
  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname
    if (!/^\/(api|snapshots|media)(\/|$)/.test(pathname)) return env.ASSETS.fetch(request)
    try { return await dispatch(request, env, ctx) }
    catch (error) {
      if (error instanceof HttpError) return json({ detail: error.message }, error.status)
      if (error instanceof URIError) return json({ detail: 'Invalid URL.' }, 400)
      console.error('Campus API request failed', { method: request.method, error: error.name })
      return json({ detail: 'Campus data is temporarily unavailable.' }, 503)
    }
  },
}
