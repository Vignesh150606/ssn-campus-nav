import { useEffect, useRef, useState } from 'react'
import { MapContainer, TileLayer, CircleMarker, Polyline, Marker, Circle, Popup } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { adminFetch } from './adminShared'
import { API_BASE } from '../../apiBase'
import { campusMapOptions, campusTileOptions } from '../../map/campusBasemap'

const CAMPUS_CENTER = [12.7510, 80.1970]
const MAP_SIZE = { height: '100%', width: '100%' }

const TOOLS = [
  ['graph', 'Map'],
  ['gps', 'Live GPS'],
  ['snap', 'Snap a point'],
  ['inspect', 'Route check'],
  ['stats', 'Map statistics'],
  ['replay', 'Replay a trace'],
  ['export', 'Export'],
]

function TileBase() {
  return <TileLayer {...campusTileOptions} />
}

// Map: every walkway node and edge.
function GraphViewer({ token }) {
  const [graph, setGraph] = useState(null)
  const [error, setError] = useState(null)
  const [selected, setSelected] = useState(null)

  useEffect(() => {
    adminFetch('/api/admin/devtools/graph', 'GET', null, token).then(setGraph).catch(e => setError(e.message))
  }, [token])

  if (error) return <p className="staff-note" role="alert">{error}</p>
  if (!graph) return <p className="staff-empty">Loading the map…</p>

  const adjCount = {}
  for (const e of graph.edges) { adjCount[e.from] = (adjCount[e.from]||0)+1; adjCount[e.to] = (adjCount[e.to]||0)+1 }
  const maxDeg = Math.max(...Object.values(adjCount))

  return (
    <div className="devtools-split">
      <div className="devtools-map">
        <MapContainer {...campusMapOptions} center={CAMPUS_CENTER} zoom={17} style={MAP_SIZE}>
          <TileBase />
          {graph.edges.map((e, i) => (
            <Polyline key={i} positions={e.path.map(p => [p.lat, p.lng])} pathOptions={{ color: '#3A6EA5', weight: 2, opacity: 0.7 }} />
          ))}
          {graph.location_edges.map((e, i) => (
            <Polyline key={'l'+i} positions={e.path.map(p => [p.lat, p.lng])} pathOptions={{ color: '#B8860B', weight: 1.5, dashArray: '4 4' }} />
          ))}
          {graph.nodes.map(n => {
            const d = adjCount[n.id] || 0
            const color = d === maxDeg ? '#D7263D' : d === 1 ? '#E07414' : '#2E9E5B'
            return (
              <CircleMarker key={n.id} center={[n.lat, n.lng]} radius={d === maxDeg ? 6 : d === 1 ? 5 : 3.5}
                pathOptions={{ color: 'white', weight: 1, fillColor: color, fillOpacity: 0.95 }}
                eventHandlers={{ click: () => setSelected(n) }}>
                <Popup>
                  <strong>{n.id}</strong><br/>degree {d}<br/>{n.lat.toFixed(6)}, {n.lng.toFixed(6)}
                </Popup>
              </CircleMarker>
            )
          })}
        </MapContainer>
      </div>
      <div className="devtools-sidebar--narrow">
        <div className="staff-group">
          <h3>Legend</h3>
          <p>Red: busiest junction (degree {maxDeg})</p>
          <p>Orange: dead end (degree 1)</p>
          <p>Green: walkway node</p>
          <p className="staff-empty">Tap any node to see its id, degree and coordinates.</p>
        </div>
        {selected && (
          <div className="staff-note" role="status">
            <p><strong>{selected.id}</strong></p>
            <p>degree {adjCount[selected.id] || 0}</p>
            <p>{selected.lat.toFixed(6)}, {selected.lng.toFixed(6)}</p>
          </div>
        )}
        <p className="staff-empty">
          {graph.nodes.length} nodes, {graph.edges.length} edges, {graph.location_edges.length} location connectors
        </p>
      </div>
    </div>
  )
}

// Live GPS: the raw reading from this device's browser, with no smoothing.
function LiveGpsDebug() {
  const [pos, setPos] = useState(null)
  const [error, setError] = useState(null)
  const [watching, setWatching] = useState(false)
  const watchIdRef = useRef(null)
  const [history, setHistory] = useState([])

  function start() {
    if (!navigator.geolocation) { setError('Location is not available in this browser.'); return }
    setWatching(true); setError(null)
    watchIdRef.current = navigator.geolocation.watchPosition(
      (p) => {
        const entry = {
          lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy,
          altitude: p.coords.altitude, altitude_accuracy: p.coords.altitudeAccuracy,
          heading: p.coords.heading, speed: p.coords.speed, timestamp: p.timestamp,
        }
        setPos(entry)
        setHistory(h => [entry, ...h].slice(0, 20))
      },
      (err) => setError(err.message),
      { enableHighAccuracy: true, maximumAge: 0 }
    )
  }
  function stop() {
    if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
    watchIdRef.current = null; setWatching(false)
  }
  useEffect(() => () => { if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current) }, [])

  return (
    <div className="staff-group">
      <h3>Live GPS</h3>
      <p className="staff-lede">Shows exactly what this phone or browser reports, with no smoothing, the same source visitors' navigation uses.</p>
      <div className="staff-actions">
        <button type="button" className={`staff-button ${watching ? 'is-danger' : 'is-primary'}`} onClick={watching ? stop : start}>
          {watching ? 'Stop watching' : 'Start watching'}
        </button>
      </div>
      {error && <p className="staff-note" role="alert">{error}</p>}
      {pos && (
        <div className="staff-note" role="status">
          <p>Latitude: {pos.lat?.toFixed(7)}</p>
          <p>Longitude: {pos.lng?.toFixed(7)}</p>
          <p>Accuracy: {pos.accuracy_m?.toFixed(1)} m</p>
          <p>Heading: {pos.heading != null ? `${pos.heading.toFixed(1)}°` : 'none (not moving, or no compass)'}</p>
          <p>Speed: {pos.speed != null ? `${pos.speed.toFixed(2)} m/s` : 'none'}</p>
          <p>Altitude: {pos.altitude != null ? `${pos.altitude.toFixed(1)} m (±${pos.altitude_accuracy?.toFixed(1) ?? '?'} m)` : 'none'}</p>
          <p>Time: {new Date(pos.timestamp).toLocaleTimeString()}</p>
        </div>
      )}
      {history.length > 1 && (
        <div className="staff-group">
          <h3>Last {history.length} readings, newest first</h3>
          {history.map((h, i) => (
            <p key={i}>{new Date(h.timestamp).toLocaleTimeString()}: {h.lat.toFixed(6)}, {h.lng.toFixed(6)} ±{h.accuracy_m?.toFixed(0)} m</p>
          ))}
        </div>
      )}
    </div>
  )
}

// Snap a point: which walkway node a coordinate resolves to.
function SnapDebug({ token }) {
  const [lat, setLat] = useState('12.7510')
  const [lng, setLng] = useState('80.1970')
  const [accuracy, setAccuracy] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)

  async function run() {
    setLoading(true); setError(null)
    try {
      const params = new URLSearchParams({ lat, lng })
      if (accuracy) params.set('accuracy_m', accuracy)
      const res = await adminFetch(`/api/admin/devtools/snap?${params}`, 'GET', null, token)
      setResult(res)
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  function useMyLocation() {
    navigator.geolocation?.getCurrentPosition(p => {
      setLat(String(p.coords.latitude)); setLng(String(p.coords.longitude)); setAccuracy(String(Math.round(p.coords.accuracy)))
    })
  }

  return (
    <div className="devtools-split">
      <div className="devtools-sidebar">
        <h3>Snap a point</h3>
        <p className="staff-lede">Uses the same nearest-node lookup as rerouting. Shows which walkway node a point lands on and how far away it is.</p>
        <label className="staff-field">
          <span>Latitude</span>
          <input className="staff-input" value={lat} onChange={e => setLat(e.target.value)} />
        </label>
        <label className="staff-field">
          <span>Longitude</span>
          <input className="staff-input" value={lng} onChange={e => setLng(e.target.value)} />
        </label>
        <label className="staff-field">
          <span>Accuracy in metres (optional)</span>
          <input className="staff-input" value={accuracy} onChange={e => setAccuracy(e.target.value)} />
        </label>
        <div className="staff-actions">
          <button type="button" className="staff-button is-primary" onClick={run} disabled={loading}>{loading ? 'Snapping…' : 'Snap'}</button>
          <button type="button" className="staff-button" onClick={useMyLocation}>Use my location</button>
        </div>
        {error && <p className="staff-note" role="alert">{error}</p>}
        {result && (
          <div className="staff-note" role="status">
            <p>Snapped to: <strong>{result.snapped_to}</strong></p>
            <p>Distance: {result.snap_distance_m} m</p>
          </div>
        )}
      </div>
      <div className="devtools-map">
        <MapContainer {...campusMapOptions} center={[parseFloat(lat)||CAMPUS_CENTER[0], parseFloat(lng)||CAMPUS_CENTER[1]]} zoom={18} style={MAP_SIZE}>
          <TileBase />
          {lat && lng && !isNaN(parseFloat(lat)) && <Marker position={[parseFloat(lat), parseFloat(lng)]} />}
          {result && <CircleMarker center={[result.snapped_node.lat, result.snapped_node.lng]} radius={8} pathOptions={{ color: 'white', weight: 2, fillColor: '#D7263D', fillOpacity: 1 }} />}
          {result && lat && lng && (
            <Polyline positions={[[parseFloat(lat), parseFloat(lng)], [result.snapped_node.lat, result.snapped_node.lng]]} pathOptions={{ color: '#D7263D', dashArray: '4 4' }} />
          )}
        </MapContainer>
      </div>
    </div>
  )
}

// Route check: the walkway path between two places, hop by hop.
function RouteInspector({ token }) {
  const [locations, setLocations] = useState([])
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    adminFetch('/api/admin/devtools/graph', 'GET', null, token).then(g => {
      setLocations(g.locations)
      if (g.locations.length > 1) { setFromId(g.locations[0].id); setToId(g.locations[1].id) }
    }).catch(e => setError(e.message))
  }, [token])

  async function run() {
    if (!fromId || !toId) return
    setLoading(true); setError(null)
    try {
      const res = await adminFetch(`/api/admin/devtools/route-inspect?from_id=${fromId}&to_id=${toId}`, 'GET', null, token)
      setResult(res)
    } catch (e) { setError(e.message); setResult(null) }
    finally { setLoading(false) }
  }

  return (
    <div className="devtools-split">
      <div className="devtools-sidebar">
        <h3>Route check</h3>
        <label className="staff-field">
          <span>From</span>
          <select className="staff-input" value={fromId} onChange={e => setFromId(e.target.value)}>
            {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <label className="staff-field">
          <span>To</span>
          <select className="staff-input" value={toId} onChange={e => setToId(e.target.value)}>
            {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <div className="staff-actions">
          <button type="button" className="staff-button is-primary" onClick={run} disabled={loading}>
            {loading ? 'Working…' : 'Check route'}
          </button>
        </div>
        {error && <p className="staff-note" role="alert">{error}</p>}
        {result && (
          <div className="staff-group">
            <p>Total: <strong>{result.total_distance_m} m</strong>, {result.node_sequence.length} nodes</p>
            {result.hops.map((h, i) => (
              <p key={i}>{i}. {h.node}{h.distance_to_next_m != null ? `, then ${h.distance_to_next_m} m` : ''}</p>
            ))}
          </div>
        )}
      </div>
      <div className="devtools-map">
        <MapContainer {...campusMapOptions} center={CAMPUS_CENTER} zoom={17} style={MAP_SIZE}>
          <TileBase />
          {result && (
            <Polyline positions={result.hops.filter(h => h.lat != null).map(h => [h.lat, h.lng])} pathOptions={{ color: '#D7263D', weight: 4 }} />
          )}
          {result && result.hops.filter(h => h.lat != null).map((h, i) => (
            <CircleMarker key={i} center={[h.lat, h.lng]} radius={4} pathOptions={{ color: 'white', weight: 1, fillColor: '#D7263D', fillOpacity: 1 }}>
              <Popup>{h.node}</Popup>
            </CircleMarker>
          ))}
        </MapContainer>
      </div>
    </div>
  )
}

// Map statistics: counts and possible faults in the walkway graph.
function GraphStatistics({ token }) {
  const [stats, setStats] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    adminFetch('/api/admin/devtools/stats', 'GET', null, token).then(setStats).catch(e => setError(e.message))
  }, [token])

  if (error) return <p className="staff-note" role="alert">{error}</p>
  if (!stats) return <p className="staff-empty">Loading…</p>

  const rows = [
    ['Total nodes', stats.total_nodes], ['Total edges', stats.total_edges],
    ['Location connectors', stats.total_location_connectors], ['Average degree', stats.average_degree],
    ['Maximum degree', stats.max_degree], ['Busiest junction node(s)', stats.critical_junction_nodes.join(', ')],
    ['Connected components', stats.connected_components],
    ['Largest component size', `${Math.max(...stats.component_sizes)} / ${stats.total_nodes}`],
    ['Dead ends', stats.dead_end_nodes.length], ['Dead ends at a building entrance', stats.dead_ends_at_a_building_entrance.length],
    ['Isolated nodes', stats.isolated_nodes.length],
  ]

  return (
    <div className="staff-group">
      <h3>Map statistics</h3>
      <dl className="staff-figures">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {stats.isolated_nodes.length > 0 && (
        <p className="staff-note" role="alert">Isolated: {stats.isolated_nodes.join(', ')}</p>
      )}
    </div>
  )
}

// Replay a trace: step through a pasted list of GPS points on the map.
function RouteReplay() {
  const [raw, setRaw] = useState('')
  const [trace, setTrace] = useState(null)
  const [step, setStep] = useState(0)
  const [error, setError] = useState(null)
  const [playing, setPlaying] = useState(false)
  const intervalRef = useRef(null)

  function load() {
    setError(null)
    try {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Expected a non-empty JSON array of {lat, lng} points.')
      for (const p of parsed) {
        if (typeof p.lat !== 'number' || typeof p.lng !== 'number') throw new Error('Every point needs numeric lat and lng.')
      }
      setTrace(parsed); setStep(0)
    } catch (e) { setError(e.message); setTrace(null) }
  }

  function play() {
    if (!trace) return
    setPlaying(true)
    intervalRef.current = setInterval(() => {
      setStep(s => {
        if (s >= trace.length - 1) { clearInterval(intervalRef.current); setPlaying(false); return s }
        return s + 1
      })
    }, 500)
  }
  function pause() { clearInterval(intervalRef.current); setPlaying(false) }
  useEffect(() => () => clearInterval(intervalRef.current), [])

  const current = trace?.[step]

  return (
    <div className="devtools-split">
      <div className="devtools-sidebar">
        <h3>Replay a trace</h3>
        <p className="staff-lede">
          Paste a JSON list of GPS points, for example from <code>window.__navLog()</code> during live navigation reshaped to <code>[&#123;lat,lng,accuracy_m?&#125;,…]</code>, then step or play it back on the map.
        </p>
        <label className="staff-field">
          <span>GPS points (JSON)</span>
          <textarea className="staff-input" rows={6} value={raw} onChange={e => setRaw(e.target.value)}
            placeholder='[{"lat":12.751,"lng":80.197,"accuracy_m":12}, ...]' />
        </label>
        <div className="staff-actions">
          <button type="button" className="staff-button is-primary" onClick={load}>Load trace</button>
        </div>
        {error && <p className="staff-note" role="alert">{error}</p>}
        {trace && (
          <div className="staff-group">
            <label className="staff-field">
              <span>Point {step + 1} of {trace.length}</span>
              <input type="range" min={0} max={trace.length - 1} value={step} onChange={e => setStep(Number(e.target.value))} />
            </label>
            <div className="staff-actions">
              <button type="button" className="staff-button" onClick={playing ? pause : play}>{playing ? 'Pause' : 'Play'}</button>
              <button type="button" className="staff-button" onClick={() => setStep(0)}>Back to start</button>
            </div>
            {current && (
              <p>{current.lat.toFixed(6)}, {current.lng.toFixed(6)}{current.accuracy_m ? ` ±${current.accuracy_m} m` : ''}</p>
            )}
          </div>
        )}
      </div>
      <div className="devtools-map">
        <MapContainer {...campusMapOptions} center={CAMPUS_CENTER} zoom={17} style={MAP_SIZE}>
          <TileBase />
          {trace && <Polyline positions={trace.slice(0, step + 1).map(p => [p.lat, p.lng])} pathOptions={{ color: '#3A6EA5', weight: 3 }} />}
          {current && <Marker position={[current.lat, current.lng]} />}
          {current?.accuracy_m && <Circle center={[current.lat, current.lng]} radius={current.accuracy_m} pathOptions={{ color: '#3A6EA5', fillOpacity: 0.1 }} />}
        </MapContainer>
      </div>
    </div>
  )
}

// Export: download the walkway graph in three formats.
const EXPORTS = [
  ['json', 'walkway_graph.json', 'Raw graph, the same shape the server uses'],
  ['geojson', 'walkway_graph.geojson', 'Opens directly in QGIS or geojson.io'],
  ['graphviz', 'walkway_graph.dot', 'For Graphviz (dot or neato)'],
]

function ExportGraph({ token }) {
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)

  async function download(fmt, filename) {
    setBusy(fmt); setError(null)
    try {
      const res = await fetch(`${API_BASE}/api/admin/devtools/export/${fmt}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error(`Export failed (${res.status})`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = filename
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
    } catch (e) { setError(e.message) }
    finally { setBusy(null) }
  }

  return (
    <div className="staff-group">
      <h3>Export</h3>
      {error && <p className="staff-note" role="alert">{error}</p>}
      {EXPORTS.map(([fmt, filename, hint]) => (
        <div key={fmt} className="staff-row">
          <div>
            <strong>{filename}</strong>
            <p>{hint}</p>
          </div>
          <div className="staff-actions">
            <button type="button" className="staff-button" disabled={busy !== null} onClick={() => download(fmt, filename)}>
              {busy === fmt ? 'Downloading…' : 'Download'}
            </button>
          </div>
        </div>
      ))}
      <p className="staff-empty">
        The same files are kept in <code>docs/graph/</code> in the repo (made by <code>backend/scripts/generate_graph_docs.py</code>). These buttons are for a quick download without shell access.
      </p>
    </div>
  )
}

export default function DevTools({ token }) {
  const [tool, setTool] = useState('graph')

  return (
    <section className="staff-panel is-wide">
      <h2>Map Tools</h2>
      <p className="staff-lede">Checks for the walkway map and GPS. Nothing here changes what visitors see.</p>
      <div className="devtools">
        <div className="devtools-tabbar">
          {TOOLS.map(([id, label]) => (
            <button key={id} type="button" className="staff-button" aria-pressed={tool === id} onClick={() => setTool(id)}>{label}</button>
          ))}
        </div>
        <div className="devtools-body">
          {tool === 'graph' && <GraphViewer token={token} />}
          {tool === 'gps' && <LiveGpsDebug />}
          {tool === 'snap' && <SnapDebug token={token} />}
          {tool === 'inspect' && <RouteInspector token={token} />}
          {tool === 'stats' && <GraphStatistics token={token} />}
          {tool === 'replay' && <RouteReplay />}
          {tool === 'export' && <ExportGraph token={token} />}
        </div>
      </div>
    </section>
  )
}
