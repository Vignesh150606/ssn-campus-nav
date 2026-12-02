// Applies graph-edits.json to backend/data/walkway_graph.json (keeps CRLF, 2-space indent,
// no trailing newline, like the Python writer). Then run: python3 backend/scripts/bake_static_data.py
// Usage: node tools/graph-review/apply-edits.mjs [--check]   (--check prints a summary, writes nothing)
import { readFile, writeFile } from 'node:fs/promises'

const root = new URL('../../', import.meta.url)
const graphUrl = new URL('backend/data/walkway_graph.json', root)
const edits = JSON.parse(await readFile(new URL('graph-edits.json', import.meta.url), 'utf8'))
const raw = await readFile(graphUrl, 'utf8')
const graph = JSON.parse(raw)
const dry = process.argv.includes('--check')

const M = 6371000 * Math.PI / 180 // metres per degree (same sphere as the Python haversine)
const round6 = n => Math.round(n * 1e6) / 1e6
const haversine = (a, b) => {
  const r = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}
const length = path => path.reduce((s, p, i) => (i ? s + haversine(path[i - 1], p) : 0), 0)
const onCircle = (c, radius, bearing) => {
  const b = bearing * Math.PI / 180
  return { lat: round6(c.lat + radius * Math.cos(b) / M), lng: round6(c.lng + radius * Math.sin(b) / (M * Math.cos(c.lat * Math.PI / 180))) }
}

const nodes = new Map(graph.nodes.map(n => [n.id, n]))
const touched = new Set()
const moved = new Set()
const setPos = (id, p) => {
  const n = nodes.get(id)
  if (!n) throw new Error('Unknown node ' + id)
  n.lat = p.lat; n.lng = p.lng; moved.add(id)
}

for (const [id, p] of Object.entries(edits.moves)) setPos(id, p)

const arcEdges = new Set()
for (const ring of edits.rings) {
  for (const [id, bearing] of Object.entries(ring.nodes)) setPos(id, onCircle(ring.center, ring.radiusM, bearing))
  for (const [a, b] of ring.arcs) {
    const index = graph.edges.findIndex(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))
    if (index < 0) throw new Error('No edge between ' + a + ' and ' + b)
    const edge = graph.edges[index]
    let from = ring.nodes[edge.from]
    const to = ring.nodes[edge.to]
    let sweep = ((to - from) % 360 + 540) % 360 - 180 // shortest signed sweep
    if (Math.abs(Math.abs(sweep) - 180) < 1e-9) throw new Error('Ambiguous arc ' + a + '-' + b)
    const steps = Math.max(1, Math.round(Math.abs(sweep) / ring.stepDeg))
    const path = [{ lat: nodes.get(edge.from).lat, lng: nodes.get(edge.from).lng }]
    for (let i = 1; i < steps; i++) path.push(onCircle(ring.center, ring.radiusM, from + sweep * i / steps))
    path.push({ lat: nodes.get(edge.to).lat, lng: nodes.get(edge.to).lng })
    edge.path = path
    arcEdges.add(index)
    touched.add(edge)
  }
}

for (const [id, p] of Object.entries(edits.roadSnaps || {})) { if (nodes.has(id)) setPos(id, p) }

// New nodes and the paths you drew, then re-point place connectors onto them.
for (const n of edits.addNodes || []) {
  if (nodes.has(n.id)) continue // already added by an earlier run
  const node = { id: n.id, lat: n.lat, lng: n.lng }
  graph.nodes.push(node); nodes.set(n.id, node)
  console.log('added node ' + n.id)
}
for (const e of edits.addEdges || []) {
  if (graph.edges.some(x => (x.from === e.from && x.to === e.to) || (x.from === e.to && x.to === e.from))) continue
  const a = nodes.get(e.from); const b = nodes.get(e.to)
  if (!a || !b) throw new Error('addEdges: unknown node in ' + e.from + '-' + e.to)
  const path = [{ lat: a.lat, lng: a.lng }, ...(e.via || []), { lat: b.lat, lng: b.lng }]
  graph.edges.push({ from: e.from, to: e.to, distance_m: Math.round(length(path) * 100) / 100, path })
  console.log('added path ' + e.from + '-' + e.to + ' ' + graph.edges.at(-1).distance_m + ' m')
}
for (const [place, nodeId] of Object.entries(edits.relinkLocations || {})) {
  const le = graph.location_edges.find(x => x.from === place)
  const n = nodes.get(nodeId)
  if (!le || !n || le.to === nodeId) continue
  le.to = nodeId
  le.path = [le.path[0], { lat: n.lat, lng: n.lng }]
  le.distance_m = Math.round(length(le.path) * 100) / 100
  console.log('relinked ' + place + ' to ' + nodeId + ' (' + le.distance_m + ' m)')
}

// Keep every other path attached to its (possibly moved) end nodes.
const report = []
const fix = (edge, label) => {
  let changed = false
  const first = edge.path[0]; const last = edge.path[edge.path.length - 1]
  if (moved.has(edge.from)) { const n = nodes.get(edge.from); if (first.lat !== n.lat || first.lng !== n.lng) { edge.path[0] = { lat: n.lat, lng: n.lng }; changed = true } }
  if (moved.has(edge.to)) { const n = nodes.get(edge.to); if (last.lat !== n.lat || last.lng !== n.lng) { edge.path[edge.path.length - 1] = { lat: n.lat, lng: n.lng }; changed = true } }
  if (changed || touched.has(edge)) {
    const before = edge.distance_m
    edge.distance_m = Math.round(length(edge.path) * 100) / 100
    report.push(label + ' ' + edge.from + '-' + edge.to + ' ' + before + ' -> ' + edge.distance_m + ' m (' + edge.path.length + ' points)')
  }
}
graph.edges.forEach((e, i) => fix(e, 'edge ' + i + (arcEdges.has(i) ? ' arc' : '')))
graph.location_edges.forEach(e => fix(e, 'location'))

// Remove paths that cross somewhere nobody can walk (for example through the fountain).
for (const [a, b] of edits.removeEdges || []) {
  const index = graph.edges.findIndex(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))
  if (index < 0) continue // already removed by an earlier run
  graph.edges.splice(index, 1)
  report.push('removed path ' + a + '-' + b)
}

// Delete straight pass-through nodes by merging their two paths into one edge.
const turn = (a, b, c) => {
  const br = (p, q) => Math.atan2((q.lng - p.lng) * Math.cos(p.lat * Math.PI / 180), q.lat - p.lat) * 180 / Math.PI
  let d = br(b, c) - br(a, b)
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return Math.abs(d)
}
const MAX_EDGE_M = 100
const deleted = []
const kept = []
const connectors = new Set(graph.location_edges.map(e => e.to))
for (const id of edits.deleteNodes || []) {
  if (!nodes.has(id)) continue // already deleted by an earlier run
  const idx = graph.edges.map((e, i) => (e.from === id || e.to === id) ? i : -1).filter(i => i >= 0)
  if (idx.length !== 2 || connectors.has(id)) { kept.push(id + ': not a plain degree-2 node'); continue }
  const [e1, e2] = idx.map(i => graph.edges[i])
  const orient = e => e.to === id ? e : { ...e, from: e.to, to: e.from, path: [...e.path].reverse() } // ends at id
  const a = orient(e1)
  const b = orient(e2) // ends at id, so reverse it to start at id
  const otherA = a.from
  const otherB = b.from
  const path = [...a.path, ...[...b.path].reverse().slice(1)]
  const mid = nodes.get(id)
  const pa = path[path.findIndex(p => p.lat === mid.lat && p.lng === mid.lng) - 1]
  const pb = path[path.findIndex(p => p.lat === mid.lat && p.lng === mid.lng) + 1]
  if (!pa || !pb || turn(pa, mid, pb) > 15) { kept.push(id + ': no longer straight after other edits'); continue }
  if (otherA === otherB) { kept.push(id + ': would create a loop'); continue }
  if (graph.edges.some(e => (e.from === otherA && e.to === otherB) || (e.from === otherB && e.to === otherA))) { kept.push(id + ': would duplicate an existing edge'); continue }
  if (Boolean(e1.hostel_only) !== Boolean(e2.hostel_only)) { kept.push(id + ': hostel flags differ'); continue }
  const merged = { from: otherA, to: otherB, distance_m: 0, path: path.filter(p => !(p.lat === mid.lat && p.lng === mid.lng)) }
  merged.distance_m = Math.round(length(merged.path) * 100) / 100
  // build_walkway_graph.py keeps every edge at 100 m or less so live GPS can snap along long roads.
  if (merged.distance_m > MAX_EDGE_M) { kept.push(id + ': merged edge would be ' + merged.distance_m + ' m (limit ' + MAX_EDGE_M + ' m)'); continue }
  if (e1.hostel_only) merged.hostel_only = true
  const first = Math.min(...idx)
  graph.edges[first] = merged
  graph.edges.splice(Math.max(...idx), 1)
  graph.nodes.splice(graph.nodes.findIndex(n => n.id === id), 1)
  nodes.delete(id)
  deleted.push(id)
  report.push('deleted ' + id + ', merged ' + otherA + '-' + otherB + ' = ' + merged.distance_m + ' m')
}
if (deleted.length || kept.length) console.log('deleted', deleted.length, '| kept', kept.length, kept.join('; '))

console.log(report.join('\n'))
console.log('moved nodes:', [...moved].join(', '))
if (!dry) {
  // Python writes whole-number floats as 8.0; JSON.stringify writes 8. Match Python to keep the diff small.
  const text = JSON.stringify(graph, null, 2).replace(/("distance_m": -?\d+)(,?)\n/g, '$1.0$2\n').replace(/\n/g, '\r\n')
  await writeFile(graphUrl, text)
  console.log('Wrote backend/data/walkway_graph.json. Now run: python3 backend/scripts/bake_static_data.py')
}
