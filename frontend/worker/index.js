import qrcode from 'qrcode-generator'
import graph from '../public/data/graph.json' with { type: 'json' }
import { nearestNode, routeBetweenLocations, routeFromPoint, inspectRoute, snapForDestination } from '../src/offline/offlineRouter.js'
import { searchCampusLocations } from '../src/routing/searchLocations.js'
import { account, audit, authenticate, festAdmins, login, logout, onlySuper } from './auth.js'
import { adminEvents, getEvent, getPublicEvent, requireOwner, scheduleQuery, serializeEvent, scheduleOffId, venues } from './events.js'
import { HttpError, fail, first, json, rows, stmt } from './http.js'
import { adminMenu, eventImages, publicImageNotFound, serveMedia, serveMenu } from './media.js'
import { analyticsSummary, recordAnalytics } from './activity.js'
import { closureExists, getClosures, isoDay, publicData, scheduleEnabled, snapshotResponse } from './snapshots.js'

const locations = [...venues.values()]
const graphNodes = new Map(graph.nodes.map(node => [node.id, node]))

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

function graphStats() {
  const links = new Map(graph.nodes.map(n => [n.id, new Set()]))
  for (const e of graph.edges) {
    links.get(e.from).add(e.to)
    links.get(e.to).add(e.from)
  }
  const unseen = new Set(links.keys())
  const sizes = []
  while (unseen.size) {
    const stack = [unseen.values().next().value]
    let count = 0
    while (stack.length) {
      const id = stack.pop()
      if (!unseen.delete(id)) continue
      count++
      stack.push(...links.get(id))
    }
    sizes.push(count)
  }
  const max = Math.max(...[...links.values()].map(neighbors => neighbors.size))
  const byDegree = n => [...links].filter(([, neighbors]) => neighbors.size === n).map(([id]) => id).sort()
  const entrances = new Set(graph.location_edges.map(edge => edge.to))
  return {
    total_nodes: links.size, total_edges: graph.edges.length, total_location_connectors: graph.location_edges.length,
    average_degree: Math.round(2000 * graph.edges.length / links.size) / 1000,
    max_degree: max, critical_junction_nodes: byDegree(max), connected_components: sizes.length,
    component_sizes: sizes.sort((a, b) => b - a), dead_end_nodes: byDegree(1),
    dead_ends_at_a_building_entrance: byDegree(1).filter(id => entrances.has(id)), isolated_nodes: byDegree(0),
  }
}

function graphExport(format) {
  if (format === 'json') return json(graph)
  if (format === 'geojson') {
    const point = ({ lat, lng }) => [lng, lat]
    return json({ type: 'FeatureCollection', features: [
      ...graph.nodes.map(n => ({ type: 'Feature', geometry: { type: 'Point', coordinates: point(n) }, properties: { id: n.id } })),
      ...[...graph.edges, ...graph.location_edges].map(e => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: e.path.map(point) },
        properties: { from: e.from, to: e.to, distance_m: e.distance_m },
      })),
    ] })
  }
  if (format === 'graphviz') {
    const edges = [...graph.edges, ...graph.location_edges].map(e => `  "${e.from}" -- "${e.to}" [label="${e.distance_m} m"];`)
    return new Response(['graph Campus {', ...edges, '}'].join('\n'), {
      headers: { 'Content-Type': 'text/vnd.graphviz', 'Cache-Control': 'no-store' },
    })
  }
  fail(404, 'Export format not found.')
}

async function devtools(url, db, name, format) {
  if (name === 'graph') return json({ ...graph, locations })
  if (name === 'stats') return json(graphStats())
  if (name === 'export') return graphExport(format)
  if (name === 'snap') {
    const lat = coordinate(url, 'lat', 90)
    const lng = coordinate(url, 'lng', 180)
    const to = url.searchParams.get('to_id')
    const accuracy = url.searchParams.has('accuracy_m') ? coordinate(url, 'accuracy_m', 100000) : null
    const snap = to
      ? snapForDestination(graph, await getClosures(db), lat, lng, to, accuracy)
      : nearestNode(graph, lat, lng)
    if (!snap.id) fail(404, 'No nodes in the graph.')
    const { lat: snappedLat, lng: snappedLng } = graphNodes.get(snap.id)
    return json({ query: { lat, lng, accuracy_m: accuracy, to_id: to }, snapped_to: snap.id,
      snapped_node: { lat: snappedLat, lng: snappedLng }, snap_distance_m: Math.round(snap.dist * 100) / 100 })
  }
  if (name === 'route-inspect') {
    const from = url.searchParams.get('from_id')
    const to = url.searchParams.get('to_id')
    const segs = await getClosures(db)
    try { return json(inspectRoute(graph, segs, from, to)) }
    catch (error) { fail(404, error.message) }
  }
  fail(404, 'Tool not found.')
}

function eventQR(url, id, cacheControl) {
  const qr = qrcode(0, 'M')
  qr.addData(new URL('/event/' + encodeURIComponent(id), url.origin).href)
  qr.make()
  return new Response(qr.createSvgTag({ cellSize: 5, margin: 20, scalable: true }), {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
  })
}

async function adminAPI(request, url, db, parts, ctx) {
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
    return json({ message: 'Public data published.' })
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
  if (kind === 'diagnostics' && id === 'menu-system' && method === 'GET') {
    await first(db, 'SELECT id FROM media LIMIT 1')
    await first(db, 'SELECT venue_id FROM menus LIMIT 1')
    return json({ client_ok: true, table_exists: true, bucket_exists: true, expected_bucket_name: 'Cloudflare D1 media' })
  }
  if (kind === 'audit-log' && method === 'GET') {
    const count = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || 200))
    return json((await rows(db, 'SELECT * FROM audit ORDER BY id DESC LIMIT ?', count))
      .map(row => ({ ...row, details: JSON.parse(row.details) })))
  }
  if (kind === 'analytics' && id === 'summary' && method === 'GET') return analyticsSummary(db, url, admin)
  if (kind === 'devtools' && method === 'GET') return devtools(url, db, id, action)
  fail(404, 'Endpoint not found.')
}

async function dispatch(request, env, ctx) {
  const url = new URL(request.url)
  const db = env.DB
  const parts = url.pathname.split('/').slice(1).map(decodeURIComponent)
  const [root, kind, id, action] = parts
  if (root === 'api' && kind === 'admin') {
    if (request.headers.has('Origin') && request.headers.get('Origin') !== url.origin) fail(403, 'Cross-site admin requests are disabled.')
    return adminAPI(request, url, db, parts, ctx)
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
