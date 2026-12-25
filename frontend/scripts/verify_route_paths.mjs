// Desk check of every campus route: all place pairs, and rerouting from every
// step of every walk. Geometry that only a person on campus can settle is
// listed below; a new entry fails, so map edits cannot add one unnoticed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findRoute, findRouteFromPoint, HOSTEL_DEST, pointDist, WALKING_MPS } from '../src/offline/offlineRouter.js'

const read = name => JSON.parse(readFileSync(new URL('../public/data/' + name + '.json', import.meta.url)))
const graph = read('graph'), places = read('locations'), roads = read('closures')
const gap = (a, b) => pointDist(a.lat, a.lng, b.lat, b.lng)
const length = path => path.slice(1).reduce((sum, point, i) => sum + gap(path[i], point), 0)
const faults = []
const fault = (kind, text) => faults.push(kind + ': ' + text)

const detours = []
let pairs = 0, steps = 0
for (const from of places) for (const to of places) {
  if (from === to) continue
  pairs++
  const name = from.id + ' to ' + to.id
  const route = findRoute(graph, roads, from.id, to.id)
  if (!route.path || route.error) { fault('no route', name); continue }
  const total = length(route.path)
  if (gap(route.path[0], from) > 40) fault('starts away from the place', name + ' ' + gap(route.path[0], from))
  if (gap(route.path.at(-1), to) > 40) fault('ends away from the place', name + ' ' + gap(route.path.at(-1), to))
  if (Math.abs(total - route.distance_m) > 5 + total * 0.02) fault('distance differs from the drawn line', `${name} ${route.distance_m} vs ${total}`)
  if (Math.abs(route.eta_minutes - route.distance_m / WALKING_MPS / 60) > 1.1) fault('walking time', `${name} ${route.eta_minutes}`)
  const straight = gap(from, to)
  if (straight > 60 && total / straight > 2.2) detours.push([from.id, to.id].sort().join(' and '))
  if (HOSTEL_DEST.has(from.id) === HOSTEL_DEST.has(to.id)) {
    const back = findRoute(graph, roads, to.id, from.id)
    if (Math.abs(back.distance_m - route.distance_m) > 1) fault('there and back differ', `${name} ${route.distance_m} vs ${back.distance_m}`)
  }
  // Rerouting joins at a path node, so a person between two nodes can be sent
  // back a little (59 m extra at worst today). It must never get worse.
  let left = total
  for (let i = 1; i < route.path.length - 1; i++) {
    left -= gap(route.path[i - 1], route.path[i])
    steps++
    const again = findRouteFromPoint(graph, roads, route.path[i].lat, route.path[i].lng, to.id, { accuracyM: 10 })
    if (!again.path) { fault('lost mid-walk', name); break }
    if (length(again.path) > left + 60) { fault('reroute sends you back', `${name} step ${i}: ${Math.round(length(again.path))} vs ${Math.round(left)} left`); break }
  }
}

// Paths that cross on the map without a junction, and dead ends close to another path.
const nodes = new Map(graph.nodes.map(node => [node.id, node]))
const cos = Math.cos(12.7515 * Math.PI / 180) * 111320
const xy = p => [p.lng * cos, p.lat * 110574]
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
const segments = graph.edges.flatMap((edge, e) => edge.path.slice(1).map((end, i) => ({ e, edge, a: xy(edge.path[i]), b: xy(end) })))
const crossings = new Set()
for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
  const s = segments[i], t = segments[j]
  if (s.e === t.e || [s.edge.from, s.edge.to].some(id => id === t.edge.from || id === t.edge.to)) continue
  if (cross(s.a, s.b, t.a) * cross(s.a, s.b, t.b) < 0 && cross(t.a, t.b, s.a) * cross(t.a, t.b, s.b) < 0) {
    crossings.add([s, t].map(x => [x.edge.from, x.edge.to].sort().join('-')).sort().join(' x '))
  }
}
const degree = new Map()
for (const edge of [...graph.edges, ...graph.location_edges]) for (const id of [edge.from, edge.to]) degree.set(id, (degree.get(id) || 0) + 1)
const toSegment = (p, { a, b }) => {
  const d = [b[0] - a[0], b[1] - a[1]], size = d[0] ** 2 + d[1] ** 2
  const t = size ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / size)) : 0
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1])
}
const deadEnds = []
for (const [id, node] of nodes) {
  if (degree.get(id) !== 1) continue
  const near = segments.filter(s => s.edge.from !== id && s.edge.to !== id).map(s => [toSegment(xy(node), s), s.edge]).sort((a, b) => a[0] - b[0])[0]
  if (near[0] < 12) deadEnds.push(`${id} near ${[near[1].from, near[1].to].sort().join('-')}`)
}

// Settle these on campus (docs/ROADMAP.md). Remove an entry once it is fixed.
const toCheck = {
  crossings: ['n_0-n_107 x n_108-n_190', 'n_2-n_3 x n_41-n_42'],
  deadEnds: ['n_48 near n_49-n_50', 'n_68 near n_60-n_61', 'n_73 near n_53-n_70', 'n_89 near n_168-n_169'],
  detours: [
    'biomed-block and boys-hostel-office',
    'boys-hostel-office and chemical-block',
    'boys-hostel-office and medical-center',
    'cdc-block and central-library',
    'cdc-block and it-block',
    'central-library and it-block',
    'central-library and ssn-fountain',
    'cse-block and open-air-theatre',
    'ece-block and ssn-fountain',
    'main-canteen and mech-block',
    'main-canteen and sports-complex',
    'mech-block and sports-complex',
    'mech-block and sports-complex-main',
  ],
}
assert.deepEqual(faults, [])
const found = { crossings: [...crossings], deadEnds, detours: [...new Set(detours)] }
for (const key of Object.keys(toCheck)) assert.deepEqual(found[key].sort(), toCheck[key].sort(), 'New or fixed: ' + key)
console.log(`PASS: ${pairs} routes and ${steps} mid-walk reroutes; ${Object.values(toCheck).flat().length} known spots still to check on foot.`)
