// Measures odd geometry in the walkway graph. Read-only; never edits graph files.
// Used by serve.mjs and runnable alone: node tools/graph-review/analyze.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = new URL('../../', import.meta.url)
const R = 6371008.8
const LAT0 = 12.751
const mx = Math.cos(LAT0 * Math.PI / 180) * Math.PI / 180 * R
const my = Math.PI / 180 * R
const toXY = p => [(p.lng - 80.196) * mx, (p.lat - LAT0) * my]
const fromXY = ([x, y]) => ({ lat: LAT0 + y / my, lng: 80.196 + x / mx })
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const bearing = (a, b) => Math.atan2(b[0] - a[0], b[1] - a[1])
const turnDeg = (a, b, c) => {
  let d = (bearing(b, c) - bearing(a, b)) * 180 / Math.PI
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return d
}

function segIntersect(p, p2, q, q2) {
  const d = (p2[0] - p[0]) * (q2[1] - q[1]) - (p2[1] - p[1]) * (q2[0] - q[0])
  if (Math.abs(d) < 1e-9) return false
  const t = ((q[0] - p[0]) * (q2[1] - q[1]) - (q[1] - p[1]) * (q2[0] - q[0])) / d
  const u = ((q[0] - p[0]) * (p2[1] - p[1]) - (q[1] - p[1]) * (p2[0] - p[0])) / d
  return t > 0.001 && t < 0.999 && u > 0.001 && u < 0.999
}

function pointInRing(pt, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// Least-squares circle through points; returns centre, radius and worst residual (metres).
function fitCircle(points) {
  const n = points.length
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxxx = 0, syyy = 0, sxyy = 0, sxxy = 0
  for (const [x, y] of points) {
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y
    sxxx += x ** 3; syyy += y ** 3; sxyy += x * y * y; sxxy += x * x * y
  }
  const A = n * sxx - sx * sx, B = n * sxy - sx * sy, C = n * syy - sy * sy
  const D = 0.5 * (n * sxyy - sx * syy + n * sxxx - sx * sxx)
  const E = 0.5 * (n * sxxy - sy * sxx + n * syyy - sy * syy)
  const den = A * C - B * B
  if (Math.abs(den) < 1e-9) return null
  const cx = (D * C - B * E) / den
  const cy = (A * E - B * D) / den
  const r = points.reduce((s, p) => s + dist(p, [cx, cy]), 0) / n
  const worst = Math.max(...points.map(p => Math.abs(dist(p, [cx, cy]) - r)))
  return { center: fromXY([cx, cy]), radius: r, worst }
}

export async function loadInputs() {
  const read = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'))
  const graph = await read('frontend/public/data/graph.json')
  const locations = await read('frontend/public/data/locations.json')
  let buildings = []
  try {
    const osm = await read('tools/basemap/osm-campus.geojson')
    buildings = osm.features.filter(f => f.properties.layer === 'building' &&
      (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'))
      .flatMap(f => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)
        .map(poly => poly[0].map(([lng, lat]) => toXY({ lat, lng }))))
  } catch { /* buildings are optional */ }
  let roads = []
  try {
    const osm = await read('tools/basemap/osm-campus.geojson')
    roads = osm.features.filter(f => ['road', 'mainRoad', 'walkway'].includes(f.properties.layer) && f.geometry.type === 'LineString')
      .map(f => ({ layer: f.properties.layer, line: f.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })) }))
  } catch { /* roads are optional */ }
  return { graph, locations, buildings, roads }
}

// Closest point on a polyline (metres) plus the line's bearing there.
function nearestOnLine(p, line) {
  let best = null
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]; const b = line[i + 1]
    const dx = b[0] - a[0]; const dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0
    const q = [a[0] + t * dx, a[1] + t * dy]
    const d = dist(p, q)
    if (!best || d < best.d) best = { d, q, bearing: Math.atan2(dx, dy) * 180 / Math.PI }
  }
  return best
}
const angleBetween = (a, b) => { let d = Math.abs(a - b) % 180; if (d > 90) d = 180 - d; return d }

export function analyze({ graph, locations, buildings, roads = [] }) {
  const nodes = new Map(graph.nodes.map(n => [n.id, { ...n, xy: toXY(n) }]))
  const adj = new Map([...nodes.keys()].map(id => [id, []]))
  graph.edges.forEach((e, index) => {
    adj.get(e.from).push({ other: e.to, index })
    adj.get(e.to).push({ other: e.from, index })
  })
  const findings = []
  const add = (kind, score, at, text, extra = {}) => findings.push({ id: kind + '-' + findings.length, kind, score: Math.round(score * 10) / 10, at, text, ...extra })

  // Full polyline of an edge in metres, endpoints included.
  const edgeLine = e => [nodes.get(e.from).xy, ...e.path.slice(1, -1).map(toXY), nodes.get(e.to).xy]

  // Chains: runs of degree-2 nodes between anchors (degree != 2).
  const used = new Set()
  const chains = []
  for (const [id, list] of adj) {
    if (list.length === 2) continue
    for (const first of list) {
      if (used.has(first.index)) continue
      const ids = [id]
      const edgeIdx = []
      let prev = id
      let step = first
      for (;;) {
        used.add(step.index)
        edgeIdx.push(step.index)
        ids.push(step.other)
        const nextList = adj.get(step.other)
        if (nextList.length !== 2) break
        const next = nextList.find(x => x.index !== step.index)
        prev = step.other
        step = next
        if (used.has(step.index)) break
      }
      chains.push({ ids, edgeIdx })
    }
  }
  // Pure loops of degree-2 nodes
  for (const [id, list] of adj) {
    if (list.length !== 2 || list.some(x => used.has(x.index))) continue
    const ids = [id]; const edgeIdx = []
    let step = list[0]
    for (;;) {
      used.add(step.index); edgeIdx.push(step.index); ids.push(step.other)
      if (step.other === id) break
      const next = adj.get(step.other).find(x => x.index !== step.index)
      if (!next || used.has(next.index)) break
      step = next
    }
    chains.push({ ids, edgeIdx })
  }

  const chainLine = chain => {
    const out = []
    chain.edgeIdx.forEach((ei, k) => {
      const e = graph.edges[ei]
      let line = edgeLine(e)
      if (e.from !== chain.ids[k]) line = line.reverse()
      out.push(...(k ? line.slice(1) : line))
    })
    return out
  }

  for (const chain of chains) {
    const line = chainLine(chain)
    if (line.length < 3) continue
    const turns = []
    for (let i = 1; i < line.length - 1; i++) turns.push({ i, t: turnDeg(line[i - 1], line[i], line[i + 1]), p: line[i] })
    // Sharp corners
    for (const { i, t, p } of turns) {
      if (Math.abs(t) >= 70) add('sharp-corner', Math.abs(t) / 10, fromXY(p), 'Turn of ' + Math.round(Math.abs(t)) + ' degrees', { nodes: [chain.ids[Math.min(i, chain.ids.length - 1)]] })
    }
    // Zigzag: 3+ consecutive alternating turns, each >= 15 degrees
    let run = []
    const flush = () => {
      if (run.length >= 3) {
        const mid = run[Math.floor(run.length / 2)].p
        add('zigzag', run.length * 3 + run.reduce((s, r) => s + Math.abs(r.t), 0) / 30, fromXY(mid), run.length + ' alternating turns in a row', { points: run.map(r => fromXY(r.p)) })
      }
      run = []
    }
    for (const turn of turns) {
      if (Math.abs(turn.t) < 15) { flush(); continue }
      if (run.length && Math.sign(run[run.length - 1].t) === Math.sign(turn.t)) flush()
      run.push(turn)
    }
    flush()
    // Polygonal arc: 4+ consecutive same-sign turns of 8-60 degrees that fit a circle
    let arc = []
    const flushArc = () => {
      if (arc.length >= 4) {
        const pts = [line[arc[0].i - 1], ...arc.map(a => a.p), line[arc[arc.length - 1].i + 1]]
        const fit = fitCircle(pts)
        if (fit && fit.radius < 60 && fit.worst < Math.max(1.2, fit.radius * 0.08)) {
          add('arc', 6 + arc.length, fit.center, 'Curve drawn as ' + pts.length + ' straight pieces; radius about ' + fit.radius.toFixed(1) + ' m', { radius: fit.radius, points: pts.map(fromXY) })
        }
      }
      arc = []
    }
    for (const turn of turns) {
      const ok = Math.abs(turn.t) >= 8 && Math.abs(turn.t) <= 60
      if (!ok || (arc.length && Math.sign(arc[arc.length - 1].t) !== Math.sign(turn.t))) flushArc()
      if (ok) arc.push(turn)
    }
    flushArc()
    // Kinks: a tight pair of segments with a turn
    for (const { i, t, p } of turns) {
      const a = dist(line[i - 1], line[i]); const b = dist(line[i], line[i + 1])
      if (Math.abs(t) >= 30 && Math.min(a, b) < 2.5) add('kink', 3 + Math.abs(t) / 20, fromXY(p), 'Turn of ' + Math.round(Math.abs(t)) + ' degrees with a ' + Math.min(a, b).toFixed(1) + ' m piece')
    }
  }

  // Loops of nodes that look like a circle (for example round fountain paths)
  const comps = []
  for (const chain of chains) {
    if (chain.ids[0] === chain.ids[chain.ids.length - 1] && chain.ids.length >= 6) comps.push(chain.ids.slice(0, -1))
  }
  for (const ring of comps) {
    const pts = ring.map(id => nodes.get(id).xy)
    const fit = fitCircle(pts)
    if (fit && fit.radius < 80) add('loop', 7, fit.center, 'Closed loop of ' + ring.length + ' points, radius about ' + fit.radius.toFixed(1) + ' m, worst deviation ' + fit.worst.toFixed(1) + ' m', { radius: fit.radius, points: ring.map(id => ({ lat: nodes.get(id).lat, lng: nodes.get(id).lng })) })
  }

  // Junction angles
  for (const [id, list] of adj) {
    if (list.length < 3) continue
    const here = nodes.get(id).xy
    const dirs = list.map(({ other, index }) => {
      const line = edgeLine(graph.edges[index]); const e = graph.edges[index]
      const ordered = e.from === id ? line : line.reverse()
      return { other, b: bearing(here, ordered[1]) * 180 / Math.PI, len: dist(here, ordered[1]) }
    })
    for (let i = 0; i < dirs.length; i++) for (let j = i + 1; j < dirs.length; j++) {
      let d = Math.abs(dirs[i].b - dirs[j].b) % 360
      if (d > 180) d = 360 - d
      if (d < 20) add('narrow-junction', 4 + (20 - d) / 4, fromXY(here), 'Two paths leave ' + id + ' only ' + Math.round(d) + ' degrees apart', { nodes: [id, dirs[i].other, dirs[j].other] })
    }
  }

  // Near duplicate nodes and unconnected near-misses
  const list = [...nodes.values()]
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const d = dist(list[i].xy, list[j].xy)
    if (d < 2) {
      const linked = adj.get(list[i].id).some(x => x.other === list[j].id)
      add('close-nodes', 3 + (2 - d), fromXY(list[i].xy), list[i].id + ' and ' + list[j].id + ' are ' + d.toFixed(1) + ' m apart' + (linked ? ' (joined)' : ' (not joined)'), { nodes: [list[i].id, list[j].id] })
    }
  }

  // Edge crossings with no shared node
  const lines = graph.edges.map(edgeLine)
  for (let a = 0; a < lines.length; a++) for (let b = a + 1; b < lines.length; b++) {
    const ea = graph.edges[a]; const eb = graph.edges[b]
    if (ea.from === eb.from || ea.from === eb.to || ea.to === eb.from || ea.to === eb.to) continue
    for (let i = 0; i < lines[a].length - 1; i++) for (let j = 0; j < lines[b].length - 1; j++) {
      if (segIntersect(lines[a][i], lines[a][i + 1], lines[b][j], lines[b][j + 1])) {
        add('crossing', 5, fromXY(lines[a][i]), 'Paths ' + ea.from + '-' + ea.to + ' and ' + eb.from + '-' + eb.to + ' cross without a shared point', { edges: [a, b] })
      }
    }
  }

  // Edge length vs stored distance
  graph.edges.forEach((e, index) => {
    const len = lines[index].reduce((s, p, i, arr) => i ? s + dist(arr[i - 1], p) : 0, 0)
    if (Math.abs(len - e.distance_m) > Math.max(1, e.distance_m * 0.05)) {
      add('length-mismatch', 3, fromXY(lines[index][0]), e.from + '-' + e.to + ' stored ' + e.distance_m + ' m, geometry ' + len.toFixed(1) + ' m', { edges: [index] })
    }
  })

  // Edges passing through building outlines
  const through = []
  lines.forEach((line, index) => {
    for (let i = 0; i < line.length - 1; i++) {
      for (const ring of buildings) {
        const mid = [(line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2]
        if (pointInRing(mid, ring)) { through.push({ index, mid }); return }
      }
    }
  })
  for (const { index, mid } of through) {
    const e = graph.edges[index]
    add('through-building', 2, fromXY(mid), 'Path ' + e.from + '-' + e.to + ' runs inside a building outline (may be a real corridor)', { edges: [index] })
  }

  // Suggestions (report only): straight pass-through nodes and nodes that could follow a nearby OSM road.
  const connectors = new Set((graph.location_edges || []).map(e => e.to))
  const roadLines = roads.map(r => ({ layer: r.layer, xy: r.line.map(toXY) }))
  for (const [id, entries] of adj) {
    const here = nodes.get(id)
    if (entries.length === 2 && !connectors.has(id)) {
      const [e1, e2] = entries.map(x => { const e = graph.edges[x.index]; const l = edgeLine(e); return e.from === id ? l : l.reverse() })
      const t = Math.abs(turnDeg(e1[1], here.xy, e2[1]))
      if (t < 10) add('straight-node', 2 + (10 - t) / 5, fromXY(here.xy), id + ' sits on an almost straight stretch (turn ' + t.toFixed(1) + ' degrees); it could be deleted and its two paths merged', { nodes: [id], suggest: 'delete' })
    }
    if (roadLines.length) {
      let best = null
      for (const r of roadLines) { const hit = nearestOnLine(here.xy, r.xy); if (hit && (!best || hit.d < best.d)) best = { ...hit, layer: r.layer } }
      if (best && best.d >= 1.5 && best.d <= 8) {
        const along = entries.some(x => { const e = graph.edges[x.index]; const l = edgeLine(e); const o = e.from === id ? l[1] : l[l.length - 2]; return angleBetween(bearing(here.xy, o) * 180 / Math.PI, best.bearing) < 25 })
        if (along) add('road-snap', 1 + best.d / 2, fromXY(here.xy), id + ' is ' + best.d.toFixed(1) + ' m off a nearby ' + best.layer + ' it runs along; moving it onto the road would follow it', { nodes: [id], suggest: fromXY(best.q), offset: Math.round(best.d * 10) / 10 })
      }
    }
  }

  findings.sort((a, b) => b.score - a.score)
  const fountains = locations.filter(l => /fountain|clock/i.test(l.name))
  const nearFountain = findings.filter(f => fountains.some(l => dist(toXY(f.at), toXY(l)) < 45))
  const counts = {}
  findings.forEach(f => { counts[f.kind] = (counts[f.kind] || 0) + 1 })
  return { findings, counts, nearFountain: nearFountain.map(f => f.id), chains: chains.length, nodes: graph.nodes.length, edges: graph.edges.length }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = analyze(await loadInputs())
  const out = new URL('.gate-logs/graph-review/odd-spots.json', root)
  await mkdir(new URL('./', out), { recursive: true })
  await writeFile(out, JSON.stringify(result, null, 2))
  console.log('nodes', result.nodes, 'edges', result.edges, 'chains', result.chains)
  console.log(result.counts)
  console.table(result.findings.slice(0, 25).map(f => ({ id: f.id, score: f.score, lat: f.at.lat.toFixed(6), lng: f.at.lng.toFixed(6), text: f.text.slice(0, 70) })))
  console.log('near fountain:', result.nearFountain.length)
}
