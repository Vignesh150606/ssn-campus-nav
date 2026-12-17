import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import config from '../../cloudflare.config.ts'
import { digest, newKey } from '../../worker/auth.js'
import { publicData } from '../../worker/snapshots.js'
import { encodeSnapshot, validateSnapshot } from '../export_snapshot.mjs'
import { verifyReleaseSnapshot } from '../verify_release_snapshot.mjs'

export const snapshotPath = '/data/version.json'
export const eventId = 'budget-fixture-event'
export const eventName = 'Network Budget Fixture Event'
export const pendingId = 'budget-fixture-pending'

const output = new URL('../../.cloudflare/output/v1/workers/default/', import.meta.url)
const assets = fileURLToPath(new URL('assets/', output))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2',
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
  const dataDir = new URL('assets/data/', output)
  const { sequence, hash, file, generatedAt, schemaVersion } = await verifyReleaseSnapshot(dataDir)
  const payload = await readFile(new URL(file, dataDir), 'utf8')
  assert.deepEqual(encodeSnapshot(JSON.parse(payload), sequence),
    { bytes: payload, pointer: { sequence, hash, file, generatedAt, schemaVersion } },
    'The production build must contain a consistent static pointer and payload')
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
      if (line.startsWith('/')) rules.push({ match: new URLPattern({ pathname: line.trim() }), cache: null, extra: {} })
      if (/^\s+Cache-Control:/i.test(line)) rules.at(-1).cache = line.trim().slice('Cache-Control:'.length).trim()
      const header = /^\s+(?!Cache-Control)([A-Za-z-]+):\s*(.+)$/i.exec(line)
      if (header) rules.at(-1).extra[header[1]] = header[2].trim()
      return rules
    }, [])

  const previousCache = globalThis.caches
  globalThis.caches = { default: edgeCache() }
  let outage = 0
  let staticOutage = false
  let legacyServiceWorker = false
  let serviceWorkerRevision = 0
  const activatedRevisions = new Set()
  const activationListeners = new Map()
  const releaseAssets = new Map()
  const missing = []
  let release, versionOverride
  const fixtureContext = { waitUntil(promise) { promise.catch(() => onError('Fixture cache operation failed')) } }

  async function publish() {
    const data = validateSnapshot(await publicData(env.DB))
    release = encodeSnapshot(data, (release?.pointer.sequence ?? 0) + 1)
    releaseAssets.set('/data/' + release.pointer.file, release.bytes)
    versionOverride = undefined
    return release.pointer
  }

  async function staticAsset(request) {
    const url = new URL(request.url)
    const activation = /^\/_budget\/sw-activated\/(\d+)$/.exec(url.pathname)
    if (activation) {
      const revision = Number(activation[1])
      activatedRevisions.add(revision)
      activationListeners.get(revision)?.()
      return new Response(null, { status: 204 })
    }
    const effective = redirects.find(({ match }) => match.test(url))?.target ?? url.pathname
    const relative = effective === '/' ? 'index.html' : effective.slice(1)
    const file = path.resolve(assets, relative)
    if (!path.relative(assets, file) || path.relative(assets, file).startsWith('..')) return new Response(null, { status: 404 })
    let base = file
    let content
    if (effective === snapshotPath) {
      if (staticOutage) {
        // An HTTP 429 counts as a failed poll. A connection failure separately
        // exercises the old-pointer fallback in Workbox.
        return new Response('Static data unavailable in fixture', { status: 429, headers: { 'Cache-Control': 'no-store' } })
      }
      content = versionOverride ?? JSON.stringify(release.pointer)
    } else if (effective === '/sw.js') {
      content = legacyServiceWorker
        ? await readFile(new URL('./legacyServiceWorker.js', import.meta.url))
        : (await readFile(file, 'utf8')) +
          '\nself.addEventListener("activate", event => event.waitUntil(fetch("/_budget/sw-activated/' + serviceWorkerRevision + '")))\n'
    } else if (legacyServiceWorker && effective === '/events') {
      base = 'legacy.html'
      content = '<!doctype html><html data-build="legacy-worker-snapshot"><main></main><script type="module" src="/legacy-client.js"></script></html>'
    } else if (legacyServiceWorker && effective === '/legacy-client.js') {
      content = await readFile(new URL('./legacySnapshotClient.mjs', import.meta.url))
    } else {
      content = releaseAssets.get(effective) ?? await readFile(file).catch(() => undefined)
    }
    // Production (workerd, not_found_handling single-page-application) answers any unknown
    // GET or HEAD outside runWorkerFirst with index.html, status 200 and the _headers rule for
    // the requested path, whatever the request headers. A navigation to a client route is
    // expected. Any other miss (a tile, a snapshot file) means a caller asked for a file that
    // is not deployed, so record it for the budget checks.
    if (!content && routing.notFoundHandling === 'single-page-application' && ['GET', 'HEAD'].includes(request.method)) {
      if (request.headers.get('Sec-Fetch-Mode') !== 'navigate') missing.push({ path: url.pathname, phase: phase() })
      base = path.join(assets, 'index.html')
      content = await readFile(base)
    }
    if (!content) return new Response(null, { status: 404 })
    const cache = staticHeaders.find(rule => rule.cache && rule.match.test(url))?.cache ?? 'public, max-age=0, must-revalidate'
    const extra = Object.assign({}, ...staticHeaders.filter(rule => rule.match.test(url)).map(rule => rule.extra))
    return new Response(content, { headers: { ...extra, 'Content-Type': types[path.extname(base)] ?? 'application/octet-stream', 'Cache-Control': cache } })
  }

  const env = { DB: bindSqlite(sqlite), ASSETS: { fetch: staticAsset } }
  await publish()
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
        ? new Response('Worker unavailable in fixture', { status: outage, headers: { 'Cache-Control': 'no-store' } })
        : await worker.fetch(request, env, fixtureContext)
      const responseBody = Buffer.from(await response.arrayBuffer())
      const headers = new Headers(response.headers)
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
    origin, password, closedRoad, publish,
    setOutage(status) { outage = status },
    setStaticOutage(status) { staticOutage = status },
    setLegacyServiceWorker(value) { legacyServiceWorker = value },
    updateServiceWorker() { serviceWorkerRevision++ },
    async waitForWorkerActivation() {
      const revision = serviceWorkerRevision
      if (activatedRevisions.has(revision)) return
      let timeout
      try {
        await new Promise((resolve, reject) => {
          activationListeners.set(revision, resolve)
          timeout = setTimeout(() => reject(new Error('Fixture worker did not activate after legacy windows closed')), 12_000)
        })
      } finally {
        clearTimeout(timeout)
        activationListeners.delete(revision)
      }
    },
    async reopenRoad() {
      sqlite.prepare('UPDATE closures SET closed=0 WHERE id=?').run(closedRoad)
      return publish()
    },
    version() { return release.pointer },
    overrideVersion(bytes) { versionOverride = bytes },
    overridePayload(file, bytes) { releaseAssets.set('/data/' + file, bytes) },
    overrideStaticAsset(path, bytes) { releaseAssets.set(path, bytes) },
    missingRequests: () => [...missing],
    clearMissingRequests() { missing.length = 0 },
    async setStoredEventImages(posterUrl, photoUrls) {
      sqlite.prepare("UPDATE events SET data=json_set(data,'$.poster_url',?,'$.photo_urls',json(?)) WHERE id=?")
        .run(posterUrl, JSON.stringify(photoUrls), eventId)
      sqlite.prepare('UPDATE snapshot_state SET version=max(version+1,?) WHERE id=1').run(Date.now())
      return publish()
    },
    async renamePublicEvent(name) {
      sqlite.prepare("UPDATE events SET data=json_set(data,'$.name',?) WHERE id=?").run(name, eventId)
      sqlite.prepare('UPDATE snapshot_state SET version=max(version+1,?) WHERE id=1').run(Date.now())
      return publish()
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
