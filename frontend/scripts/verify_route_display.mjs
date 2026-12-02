// Checks the display-only "follow the walker" route line (src/utils/routeDisplay.js).
import assert from 'node:assert/strict'
import { followUserLine, previewLine, remainingLine, FOLLOW_MAX_OFFSET_M } from '../src/utils/routeDisplay.js'

const LAT0 = 12.75
const LNG0 = 80.2
const mLat = 111194.9
const mLng = mLat * Math.cos(LAT0 * Math.PI / 180)
const at = (eastM, northM, extra = {}) => ({ lat: LAT0 + northM / mLat, lng: LNG0 + eastM / mLng, ...extra })
const east = p => (p.lng - LNG0) * mLng
const north = p => (p.lat - LAT0) * mLat
const bearing = (a, b) => Math.atan2(east(b) - east(a), north(b) - north(a)) * 180 / Math.PI
const turnAt = (a, b, c) => { let d = bearing(b, c) - bearing(a, b); while (d > 180) d -= 360; while (d < -180) d += 360; return Math.abs(d) }

// A straight road going north: R0 (0,0) -> R1 (0,60) -> R2 (40,60) turns east
const road = [at(0, 0, { id: 'a' }), at(0, 60, { id: 'b' }), at(40, 60, { id: 'c' })]
const asArr = p => [p.lat, p.lng]

for (const side of [2, -2, 1, -3]) {
  const user = at(side, 20)
  const out = followUserLine(road, asArr(user))
  assert.notEqual(out, road, 'a walker ' + side + ' m off the road gets a followed line')
  assert.ok(Math.abs(east(out[0]) - side) < 1e-6 && Math.abs(north(out[0]) - 20) < 1e-6, 'line starts at the walker')
  // every leg before the road vertex runs parallel to the road (no angled jump)
  for (let i = 0; i + 1 < out.length - 2; i++) assert.ok(Math.abs(bearing(out[i], out[i + 1])) < 1, 'leg ' + i + ' is parallel to the road')
  assert.equal(out.at(-2).lat, road[1].lat, 'line rejoins the road line at the vertex')
  assert.equal(out.at(-1).lng, road[2].lng, 'later vertices are untouched')
  // no point further off the road than the walker is
  for (const p of out.slice(0, -2)) assert.ok(Math.abs(east(p)) <= Math.abs(side) + 1e-6)
}

// User well off the road: unchanged
const far = at(FOLLOW_MAX_OFFSET_M + 3, 20)
assert.equal(followUserLine(road, asArr(far)), road, 'a user far from the road keeps the original line')

// Past the first vertex or poor accuracy: unchanged
assert.equal(followUserLine(road, asArr(at(1, 80))), road)
assert.equal(followUserLine(road, asArr(at(2, 20)), { accuracyM: 35 }), road)
assert.equal(followUserLine(road, null), road)

// Lead-in connector: [fix, snap node a, b, c]. The fix is 2 m beside the road, 5 m before node a.
{
  const fix = at(2, -5, { id: null })
  const route = [fix, ...road]
  const out = previewLine(route, asArr(fix))
  assert.notEqual(out, route)
  assert.equal(out.length >= 3, true)
  assert.ok(out.every(p => p.id !== 'a'), 'the displayed path skips the angled connector through the snap node')
  // The old line turned sharply at node a (connector, then the road). The new line has no sharp turn.
  const oldTurn = turnAt(route[0], route[1], route[2])
  assert.ok(oldTurn > 15, 'the old line angled at the snap node (' + oldTurn.toFixed(0) + ' degrees)')
  for (let i = 0; i + 2 < out.length - 2; i++) assert.ok(turnAt(out[i], out[i + 1], out[i + 2]) < 1, 'the new line runs straight beside the road')
}

// Lead-in connector far from the road: unchanged
{
  const fix = at(15, -5, { id: null })
  const route = [fix, ...road]
  assert.equal(previewLine(route, asArr(fix)), route)
}

// Active navigation while the match is still on the connector
{
  const fix = at(2, -5, { id: null })
  const route = [fix, ...road]
  const onConnector = [{ lat: fix.lat, lng: fix.lng }, road[0], road[1], road[2]]
  const out = remainingLine(route, onConnector, asArr(at(2, -3)))
  assert.ok(out.length >= 3 && Math.abs(east(out[0]) - 2) < 1e-6, 'nav line starts at the walker')
  // Later, match is on the road itself (path no longer shares the snap node as second point)
  const onRoad = [at(0, 10), road[1], road[2]]
  const out2 = remainingLine(route, onRoad, asArr(at(-2, 10)))
  assert.ok(Math.abs(east(out2[0]) + 2) < 1e-6, 'walker on the other side is followed too')
  assert.equal(out2.at(-1).lng, road[2].lng)
}

// Inputs are never mutated
{
  const copy = JSON.stringify(road)
  followUserLine(road, asArr(at(2, 20)))
  assert.equal(JSON.stringify(road), copy)
}

console.log('PASS: route display follows a walker 1-4 m beside the road on either side, keeps unrelated cases unchanged')
