// Turns the tool's "straight-node" and "road-snap" suggestions into graph-edits.json entries
// (roadSnaps, deleteNodes). Skips nodes that must not change: ones you moved or placed on the
// fountain ring, nodes with field-verified snap caps in the router, and snaps that would land
// within 1.5 m of another node. Run once; then run apply-edits.mjs.
import { readFile, writeFile } from 'node:fs/promises'
import { analyze, loadInputs } from './analyze.mjs'

const editsUrl = new URL('graph-edits.json', import.meta.url)
const edits = JSON.parse(await readFile(editsUrl, 'utf8'))
const inputs = await loadInputs()
// Work from the editable source graph so repeated rounds see the previous round's result.
inputs.graph = JSON.parse(await readFile(new URL('../../backend/data/walkway_graph.json', import.meta.url), 'utf8'))
const { findings } = analyze(inputs)

// Router snap caps keyed by node id (frontend/src/offline/offlineRouter.js UNVERIFIED_CONNECTOR_CAP_M)
const router = await readFile(new URL('../../frontend/src/offline/offlineRouter.js', import.meta.url), 'utf8')
const capBlock = router.match(/UNVERIFIED_CONNECTOR_CAP_M = Object\.freeze\(\{([^}]*)\}/)[1]
const capped = new Set([...capBlock.matchAll(/(n_\d+)\s*:/g)].map(m => m[1]))
const fixed = new Set([...Object.keys(edits.moves), ...edits.rings.flatMap(r => Object.keys(r.nodes))])
const protectedIds = new Set([...capped, ...fixed])

const noDeleteFlag = process.argv.includes('--no-delete')
const deleteNodes = noDeleteFlag ? [] : findings.filter(f => f.kind === 'straight-node').map(f => f.nodes[0]).filter(id => !protectedIds.has(id))
const skippedDelete = findings.filter(f => f.kind === 'straight-node').map(f => f.nodes[0]).filter(id => protectedIds.has(id))

const LAT0 = 12.751
const mx = Math.cos(LAT0 * Math.PI / 180) * Math.PI / 180 * 6371008.8
const my = Math.PI / 180 * 6371008.8
const dist = (a, b) => Math.hypot((a.lng - b.lng) * mx, (a.lat - b.lat) * my)
const round6 = n => Math.round(n * 1e6) / 1e6
const nodes = new Map(inputs.graph.nodes.map(n => [n.id, { ...n }]))

let roadSnaps = {}
const skippedSnap = []
const pos = new Map(inputs.graph.nodes.map(n => [n.id, { lat: n.lat, lng: n.lng }]))
for (const f of findings.filter(x => x.kind === 'road-snap')) {
  const id = f.nodes[0]
  if (protectedIds.has(id) || deleteNodes.includes(id)) { skippedSnap.push(id + ' (protected or being deleted)'); continue }
  const target = { lat: round6(f.suggest.lat), lng: round6(f.suggest.lng) }
  const near = [...pos.entries()].find(([other, p]) => other !== id && !deleteNodes.includes(other) && dist(p, target) < 1.5)
  if (near) { skippedSnap.push(id + ' (would land ' + dist(near[1], target).toFixed(1) + ' m from ' + near[0] + ')'); continue }
  roadSnaps[id] = target
  pos.set(id, target)
}

// Safety pass: simulate the snaps and drop any that create a new odd spot of a geometry kind.
const kinds = new Set(['sharp-corner', 'zigzag', 'kink', 'narrow-junction', 'crossing', 'close-nodes'])
const keyOf = (g, f) => f.kind + ':' + (f.nodes ? [...f.nodes].sort().join(',') : (f.edges || []).map(i => g.edges[i].from + '>' + g.edges[i].to).sort().join(','))
const simulate = snaps => {
  const g = JSON.parse(JSON.stringify(inputs.graph))
  const moved = new Map(Object.entries(snaps))
  for (const n of g.nodes) if (moved.has(n.id)) Object.assign(n, moved.get(n.id))
  for (const e of [...g.edges, ...g.location_edges]) {
    if (moved.has(e.from)) e.path[0] = { ...moved.get(e.from) }
    if (moved.has(e.to)) e.path[e.path.length - 1] = { ...moved.get(e.to) }
  }
  return { g, found: analyze({ ...inputs, graph: g }).findings.filter(f => kinds.has(f.kind)) }
}
const baseline = new Set(findings.filter(f => kinds.has(f.kind)).map(f => keyOf(inputs.graph, f)))
for (let round = 0; round < 6; round++) {
  const { g, found } = simulate(roadSnaps)
  const fresh = found.filter(f => !baseline.has(keyOf(g, f)))
  if (!fresh.length) break
  const blame = new Set()
  for (const f of fresh) {
    const ids = f.nodes || (f.edges || []).flatMap(i => [g.edges[i].from, g.edges[i].to])
    for (const id of ids) if (roadSnaps[id]) blame.add(id)
  }
  if (!blame.size) break
  for (const id of blame) { skippedSnap.push(id + ' (would create a new odd spot)'); delete roadSnaps[id] }
}

const noDelete = process.argv.includes('--no-delete')
edits.roadSnaps = { ...(edits.roadSnaps || {}), ...roadSnaps }
edits.deleteNodes = noDelete ? (edits.deleteNodes || []) : [...new Set([...(edits.deleteNodes || []), ...deleteNodes])]
await writeFile(editsUrl, JSON.stringify(edits, null, 2) + '\n')
console.log('deleteNodes', deleteNodes.length, deleteNodes.join(' '))
console.log('skipped deletes (protected):', skippedDelete.join(' ') || 'none')
console.log('roadSnaps', Object.keys(roadSnaps).length)
console.log('skipped snaps:', skippedSnap.length, skippedSnap.join('; '))
