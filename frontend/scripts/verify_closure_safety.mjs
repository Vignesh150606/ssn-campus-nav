import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findRoute, findRouteFromPoint } from '../src/offline/offlineRouter.js'

const read = name => JSON.parse(readFileSync(new URL('../public/data/' + name + '.json', import.meta.url)))
const graph = read('graph')
const locations = read('locations')
const spine = read('closures').find(s => s.id === 'seg_main_spine')
spine.closed = true
const { lat_min, lat_max, lng_min, lng_max } = spine.bbox
const inside = p => p.lat >= lat_min && p.lat <= lat_max && p.lng >= lng_min && p.lng <= lng_max
// Independent reachability oracle: remove closed edges, never use Dijkstra's cost.
const links = new Map()
for (const edge of [...graph.edges.filter(e => !(inside(e.path[0]) && inside(e.path.at(-1)))), ...graph.location_edges]) {
  for (const [a, b] of [[edge.from, edge.to], [edge.to, edge.from]]) {
    if (!links.has(a)) links.set(a, [])
    links.get(a).push(b)
  }
}
let blocked = 0, total = 0
for (const place of locations) {
  const seen = new Set([place.id])
  for (const id of seen) for (const next of links.get(id) || []) seen.add(next)
  for (const dest of locations) {
    if (dest === place) continue
    const route = findRoute(graph, [spine], place.id, dest.id)
    assert.equal(Boolean(route.blocked), !seen.has(dest.id), place.id + ' to ' + dest.id)
    if (route.blocked) {
      assert.match(route.warning, /No open route/)
      blocked++
    }
    total++
  }
}
assert.ok(blocked > 0 && blocked < total)
assert.ok(findRouteFromPoint(graph, [spine], 12.75137, 80.204085, 'cse-block').blocked)
assert.equal(findRoute(graph, [], 'main-gate', 'cse-block').warning, null)
console.log('PASS closure reachability:', blocked, 'blocked of', total)
