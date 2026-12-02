// Local-only review tool: shows the basemap, the routing graph and measured odd spots,
// and saves your change notes to .gate-logs/graph-review/notes.json (gitignored).
// Run from the repo root: node tools/graph-review/serve.mjs   then open http://127.0.0.1:5199
// It never edits graph files, binds to 127.0.0.1 only and makes no outside requests.
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { extname, normalize, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyze, loadInputs } from './analyze.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const here = fileURLToPath(new URL('./', import.meta.url))
const notesFile = join(root, '.gate-logs', 'graph-review', 'notes.json')
const port = Number(process.env.PORT || 5199)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml' }

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(body)
}
const safeFile = async (base, rel) => {
  const full = normalize(join(base, rel))
  if (!full.startsWith(base)) return null
  try { return { data: await readFile(full), type: types[extname(full)] || 'application/octet-stream' } } catch { return null }
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = decodeURIComponent(url.pathname)
    if (path === '/' || path === '/index.html') return send(res, 200, await readFile(join(here, 'index.html')), types['.html'])
    if (path === '/api/data') {
      const inputs = await loadInputs()
      const basemap = JSON.parse(await readFile(join(root, 'frontend/src/map/campusBasemap.json'), 'utf8'))
      return send(res, 200, JSON.stringify({ graph: inputs.graph, locations: inputs.locations, basemap, analysis: analyze(inputs) }))
    }
    if (path === '/api/notes' && req.method === 'GET') {
      try { return send(res, 200, await readFile(notesFile, 'utf8')) } catch { return send(res, 200, '[]') }
    }
    if (path === '/api/notes' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) return send(res, 413, '{}') }
      const notes = JSON.parse(body)
      if (!Array.isArray(notes)) return send(res, 400, '{}')
      await mkdir(join(root, '.gate-logs', 'graph-review'), { recursive: true })
      await writeFile(notesFile, JSON.stringify(notes, null, 2))
      return send(res, 200, '{"ok":true,"count":' + notes.length + '}')
    }
    const file = path.startsWith('/tiles/') ? await safeFile(join(root, 'frontend/public/tiles'), path.slice(7))
      : path.startsWith('/vendor/') ? await safeFile(join(root, 'frontend/node_modules/leaflet/dist'), path.slice(8))
        : null
    if (file) return send(res, 200, file.data, file.type)
    send(res, 404, '{"error":"not found"}')
  } catch (error) {
    send(res, 500, JSON.stringify({ error: String(error.message || error) }))
  }
}).listen(port, '127.0.0.1', () => console.log('Graph review tool: http://127.0.0.1:' + port))
