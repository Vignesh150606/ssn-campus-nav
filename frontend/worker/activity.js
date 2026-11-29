import { digest, limit, onlySuper } from './auth.js'
import { fail, json, readJSON, rows, run, stmt, text } from './http.js'
import { isoDay } from './snapshots.js'

export async function publicFeedback(request, db) {
  const input = await readJSON(request)
  if (input.rating != null && (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)) fail(422, 'Invalid rating.')
  if (input.accurate != null && typeof input.accurate !== 'boolean') fail(422, 'Invalid accuracy feedback.')
  if (input.categories != null && (!Array.isArray(input.categories) || input.categories.length > 8)) fail(422, 'Invalid categories.')
  const data = {
    destination_id: text(input.destination_id, 'Destination', 100),
    destination_name: text(input.destination_name, 'Destination', 160),
    rating: input.rating ?? null, accurate: input.accurate ?? null, arrived: input.arrived === true,
    categories: (input.categories || []).map(value => text(value, 'Category', 40)),
    comment: text(input.comment, 'Feedback', 1000), status: 'pending',
    distance_m: Number.isFinite(input.distance_m) && input.distance_m >= 0 ? input.distance_m : null,
  }
  // Record a scoped hash instead of persisting visitor IP addresses.
  await limit(db, `feedback:${await digest(request.headers.get('CF-Connecting-IP') || 'local')}`, 20, 600)
  const id = crypto.randomUUID()
  await run(db, 'INSERT INTO feedback (id,data) VALUES (?,?)', id, JSON.stringify(data))
  return json({ id, message: 'Feedback saved.' }, 201)
}

export async function adminFeedback(request, url, db, admin, id) {
  onlySuper(admin)
  if (request.method === 'GET' && !id) {
    const status = url.searchParams.get('status')
    const sql = 'SELECT id,created_at,data FROM feedback'
    const all = status
      ? await rows(db, sql + " WHERE json_extract(data,'$.status')=? ORDER BY rowid DESC LIMIT 200", status)
      : await rows(db, sql + ' ORDER BY rowid DESC LIMIT 200')
    return json(all.map(row => ({ id: row.id, created_at: row.created_at, ...JSON.parse(row.data) })))
  }
  if (!id) fail(404, 'Feedback not found.')
  let result
  if (request.method === 'PATCH') {
    const input = await readJSON(request)
    const patch = {}
    if ('status' in input) {
      if (!['pending', 'reviewed', 'resolved'].includes(input.status)) fail(422, 'Invalid feedback status.')
      patch.status = input.status
    }
    if ('resolution' in input) {
      if (input.resolution != null && !['accepted', 'fixed', 'rejected'].includes(input.resolution)) fail(422, 'Invalid resolution.')
      patch.resolution = input.resolution
    }
    if ('admin_notes' in input) patch.admin_notes = text(input.admin_notes, 'Notes', 1000)
    result = await run(db, 'UPDATE feedback SET data=json_patch(data,?) WHERE id=?', JSON.stringify(patch), id)
  } else if (request.method === 'DELETE') {
    result = await run(db, 'DELETE FROM feedback WHERE id=?', id)
  } else fail(404, 'Endpoint not found.')
  if (!result.meta.changes) fail(404, 'Feedback not found.')
  return json({ message: 'Feedback updated.' })
}

const types = {
  search: 'searches', route_requested: 'route_requests', reroute: 'reroutes',
  trip_started: 'trips_started', trip_completed: 'trips_completed', trip_cancelled: 'trips_cancelled',
  event_page_view: 'event_page_views', offline_usage: 'offline_sessions', search_empty: 'no_result_searches',
}
const dimensions = {
  search: 'query', search_empty: 'query', route_requested: 'from_id',
  trip_started: 'destination_id', reroute: 'destination_id', trip_cancelled: 'destination_id',
  event_page_view: 'event_id', weak_signal: 'snapped_to',
}

export async function recordAnalytics(request, db) {
  const { events } = await readJSON(request)
  if (!Array.isArray(events) || events.length > 30) fail(422, 'Invalid analytics batch.')
  await limit(db, `analytics:${await digest(request.headers.get('CF-Connecting-IP') || 'local')}`, 100, 600)
  const day = isoDay(Date.now())
  const counters = new Map()
  const tally = (type, dimension, count) => {
    const key = JSON.stringify([type, dimension])
    counters.set(key, (counters.get(key) || 0) + count)
  }
  const add = (type, payload) => {
    const value = payload[dimensions[type]] || (type === 'route_requested' && payload.from_gps ? 'Live GPS' : '')
    const dimension = typeof value === 'string' && /^[a-z0-9 _-]{1,80}$/i.test(value) ? value.toLowerCase() : ''
    tally(type, dimension, 1)
  }
  const recordMetric = (metric, value, maximum) => {
    if (!Number.isFinite(value) || value < 0 || value > maximum) return
    tally(metric, 'samples', 1)
    tally(metric, 'total', Math.round(value * 10))
  }
  for (const item of events) {
    const type = item?.event_type
    if (!Object.hasOwn(types, type) || type === 'search_empty') continue
    const payload = item.payload || {}
    add(type, payload)
    if (type === 'trip_completed') {
      recordMetric('trip_metres', payload.distance_m, 25000)
      recordMetric('trip_seconds', payload.duration_s, 86400)
    }
    if (['route_requested', 'reroute'].includes(type)) recordMetric('gps_accuracy', payload.accuracy_m, 10000)
    if (type === 'search' && payload.result_count === 0) add('search_empty', payload)
    if (['route_requested', 'reroute'].includes(type) && payload.accuracy_m > 30) add('weak_signal', payload)
  }
  if (counters.size) await db.batch([...counters].map(([key, count]) =>
    stmt(db, `INSERT INTO analytics (day,event_type,dimension,count) VALUES (?,?,?,?)
      ON CONFLICT(day,event_type,dimension) DO UPDATE SET count=count+excluded.count`, day, ...JSON.parse(key), count)))
  return json({ accepted: events.length })
}

export async function analyticsSummary(db, url, admin) {
  onlySuper(admin)
  const days = Math.max(1, Math.min(365, Number.parseInt(url.searchParams.get('days'), 10) || 30))
  const since = isoDay(Date.now() - (days - 1) * 86400000)
  const [data, daily] = await db.batch([
    stmt(db, 'SELECT event_type, dimension, sum(count) AS count FROM analytics WHERE day>=? GROUP BY event_type,dimension', since),
    stmt(db, "SELECT day AS period, sum(count) AS count FROM analytics WHERE day>=? AND event_type='trip_started' GROUP BY day ORDER BY day", since),
  ])
  const count = type => data.results.reduce((total, r) => total + (r.event_type === type ? r.count : 0), 0)
  const top = type => data.results.filter(r => r.event_type === type && r.dimension)
    .sort((a, b) => b.count - a.count).slice(0, 15).map(r => ({ key: r.dimension, count: r.count }))
  const average = type => {
    const samples = data.results.find(r => r.event_type === type && r.dimension === 'samples')?.count
    const sumTenths = data.results.find(r => r.event_type === type && r.dimension === 'total')?.count
    return samples ? Math.round(sumTenths / samples) / 10 : null
  }
  const bucket = key => {
    const sums = new Map()
    for (const row of daily.results) {
      const period = key(row.period)
      sums.set(period, (sums.get(period) || 0) + row.count)
    }
    return [...sums].map(([period, count]) => ({ period, count }))
  }
  const total = count('trip_completed') + count('trip_cancelled')
  return json({
    range_days: days, totals: {
      ...Object.fromEntries(Object.entries(types).map(([type, name]) => [name, count(type)])),
      navigation_success_rate: total ? count('trip_completed') / total : null,
      avg_trip_distance_m: average('trip_metres'), avg_trip_duration_s: average('trip_seconds'),
      avg_gps_accuracy_m: average('gps_accuracy'),
    },
    top_searched: top('search'), no_result_search_terms: top('search_empty'), top_destinations: top('trip_started'),
    top_starting_points: top('route_requested'), most_rerouted_destinations: top('reroute'),
    most_cancelled_destinations: top('trip_cancelled'), most_viewed_events: top('event_page_view'),
    gps_weak_signal_zones: top('weak_signal'), daily_usage: daily.results,
    weekly_usage: bucket(day => {
      const date = new Date(day)
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
      return isoDay(date)
    }),
    monthly_usage: bucket(day => day.slice(0, 7)),
  })
}
