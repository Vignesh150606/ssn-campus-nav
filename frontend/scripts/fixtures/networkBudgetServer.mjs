import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import config from '../../cloudflare.config.ts'
import { digest, newKey } from '../../worker/auth.js'

export const snapshotPath = '/snapshots/campus.json'
export const eventId = 'budget-fixture-event'
export const eventName = 'Network Budget Fixture Event'
export const pendingId = 'budget-fixture-pending'

const output = new URL('../../.cloudflare/output/v1/workers/default/', import.meta.url)
const assets = fileURLToPath(new URL('assets/', output))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
}

function bindSqlite(sqlite) {
  return {
    prepare(sql) {
      const prepared = sqlite.prepare(sql)
      const bind = (...args) => ({
        first: () => prepared.get(...args) ?? null,
        all: () => ({ results: prepared.all(...args) }),
        run: () => ({ results: [], meta: { changes: prepared.run(...args).changes } }),
      })
      return { ...bind(), bind: (...args) => bind(...args.map(arg => arg instanceof ArrayBuffer ? new Uint8Array(arg) : arg)) }
    },
    batch(statements) {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map(statement => ({
          ...statement.all(),
          meta: { changes: sqlite.prepare('SELECT changes() AS n').get().n },
        }))
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}

function edgeCache() {
  const entries = new Map()
  return {
    async match(key) {
      const entry = entries.get(key.url)
      return entry && Date.now() < entry.expires ? entry.response.clone() : undefined
    },
    async put(key, response) {
      const maxAge = Number(response.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1])
      entries.set(key.url, { response, expires: Date.now() + maxAge * 1000 })
    },
    async delete(key) { return entries.delete(key.href ?? key.url) },
  }
}

export async function startBudgetServer({ phase, record, onError }) {
  await readFile(new URL('assets/sw.js', output)).catch(() => {
    throw new Error('Cloudflare output missing. Run npm run build:cloudflare from frontend first.')
  })
  const { default: worker } = await import(new URL('bundle/index.js', output))
  const routing = config.worker.assets
  const includes = routing.runWorkerFirst.filter(rule => !rule.startsWith('!/')).map(rule => new URLPattern({ pathname: rule }))
  const excludes = routing.runWorkerFirst.filter(rule => rule.startsWith('!/')).map(rule => new URLPattern({ pathname: rule.slice(1) }))
  const isWorkerFirst = url => includes.some(pattern => pattern.test(url)) && !excludes.some(pattern => pattern.test(url))
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(await readFile(new URL('../../worker/schema.sql', import.meta.url), 'utf8'))
  const password = newKey()
  sqlite.prepare('INSERT INTO admins (id,username,role,key_hash) VALUES (?,?,?,?)')
    .run('fixture-owner', 'owner', 'superadmin', await digest(password))
  const insert = sqlite.prepare('INSERT INTO events (id,owner,status,data) VALUES (?,?,?,?)')
  for (const [id, status, name] of [[eventId, 'verified', eventName], [pendingId, 'pending', 'Network Budget Pending Event']]) {
    insert.run(id, 'fixture-owner', status, JSON.stringify({
      name, fest: 'Demo Fest', location_id: 'cse-block', date: new Date().toISOString().slice(0, 10),
      start_time: '09:00', end_time: '17:00', description: 'Isolated public test data',
    }))
  }
  const closures = JSON.parse(await readFile(new URL('assets/data/closures.json', output), 'utf8'))
  const closedRoad = closures.at(-1).id
  sqlite.prepare('INSERT INTO closures (id,closed) VALUES (?,1)').run(closedRoad)

  const redirects = (await readFile(new URL('assets/_redirects', output), 'utf8'))
    .split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(([match, target, status]) => match && target?.startsWith('/') && status === '200')
    .map(([match, target]) => ({ match: new URLPattern({ pathname: match }), target }))
  const staticHeaders = (await readFile(new URL('assets/_headers', output), 'utf8'))
    .split(/\r?\n/).reduce((rules, line) => {
      if (line.startsWith('/')) rules.push({ match: new URLPattern({ pathname: line.trim() }), cache: null })
      if (/^\s+Cache-Control:/i.test(line)) rules.at(-1).cache = line.trim().slice('Cache-Control:'.length).trim()
      return rules
    }, [])

  const previousCache = globalThis.caches
  globalThis.caches = { default: edgeCache() }
  let outage = false
  const fixtureContext = { waitUntil(promise) { promise.catch(() => onError('Fixture cache operation failed')) } }

  async function staticAsset(request) {
    const url = new URL(request.url)
    const effective = redirects.find(({ match }) => match.test(url))?.target ?? url.pathname
    const relative = effective === '/' ? 'index.html' : effective.slice(1)
    const file = path.resolve(assets, relative)
    if (!path.relative(assets, file) || path.relative(assets, file).startsWith('..')) return new Response(null, { status: 404 })
    let base = file
    let content = await readFile(file).catch(() => undefined)
    if (!content && routing.notFoundHandling === 'single-page-application' && request.headers.get('Sec-Fetch-Mode') === 'navigate') {
      base = path.join(assets, 'index.html')
      content = await readFile(base)
    }
    if (!content) return new Response(null, { status: 404 })
    const cache = staticHeaders.find(rule => rule.cache && rule.match.test(url))?.cache ?? 'public, max-age=0, must-revalidate'
    return new Response(content, { headers: { 'Content-Type': types[path.extname(base)] ?? 'application/octet-stream', 'Cache-Control': cache } })
  }

  const env = { DB: bindSqlite(sqlite), ASSETS: { fetch: staticAsset } }
  const server = http.createServer(async (incoming, outgoing) => {
    const requestPhase = phase()
    try {
      const url = new URL(incoming.url, origin)
      assert.equal(url.origin, origin)
      const body = Buffer.concat(await Array.fromAsync(incoming))
      const request = new Request(url, { method: incoming.method, headers: incoming.headers, body: body.length ? body : undefined })
      const workerFirst = isWorkerFirst(url)
      let response = workerFirst ? null : await staticAsset(request)
      const invoke = workerFirst || response.status === 404
      if (invoke) response = outage
        ? new Response('Worker quota exhausted in fixture', { status: 429, headers: { 'Cache-Control': 'no-store' } })
        : await worker.fetch(request, env, fixtureContext)
      const responseBody = Buffer.from(await response.arrayBuffer())
      const headers = new Headers(response.headers)
      // Count each scheduled snapshot refresh at the Worker boundary. The browser's
      // HTTP cache can reduce that number in production. Workbox and the edge cache stay enabled.
      if (url.pathname === snapshotPath) headers.set('Cache-Control', 'no-store')
      headers.set('Content-Length', String(responseBody.length))
      record({ host: url.host, path: url.pathname, method: request.method, phase: requestPhase, bytes: responseBody.length }, invoke ? 'worker' : 'static')
      outgoing.writeHead(response.status, Object.fromEntries(headers)).end(responseBody)
    } catch {
      onError('Local request failed during ' + requestPhase)
      outgoing.writeHead(500).end()
    }
  })
  // Defense in depth: Chromium uses this local proxy to deny egress even if a
  // future browser request bypasses Playwright's route intercept.
  server.on('connect', (_request, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin, password, closedRoad, setOutage() { outage = true },
    async renamePublicEvent(name) {
      sqlite.prepare("UPDATE events SET data=json_set(data,'$.name',?) WHERE id=?").run(name, eventId)
      await caches.default.delete(new URL(snapshotPath, origin))
    },
    pendingEventWasApproved() {
      return sqlite.prepare('SELECT status FROM events WHERE id = ?').get(pendingId)?.status === 'verified'
    },
    async close() {
      await new Promise(resolve => server.close(resolve))
      globalThis.caches = previousCache
      sqlite.close()
    },
  }
}
