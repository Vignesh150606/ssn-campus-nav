import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import tiles, { isCampusTile } from '../pwa/runtimeCaching.tiles.js'
import snapshots from '../pwa/runtimeCaching.snapshots.js'

// Workbox serializes the callback without its surrounding module bindings.
const serialized = vm.runInNewContext(`(${tiles[0].urlPattern.toString()})`)
for (let z = 14; z <= 19; z++) {
  const n = 2 ** z
  const x = Math.floor((80.198 + 180) / 360 * n)
  const rad = 12.752 * Math.PI / 180
  const y = Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n)
  for (let dx = -5; dx <= 5; dx++) for (let dy = -5; dy <= 5; dy++) {
    const url = new URL(`https://campus.test/tiles/${z}/${x + dx}/${y + dy}.png?v=release`)
    const params = { url, sameOrigin: true }
    assert.equal(serialized(params), isCampusTile(params))
    assert.equal(serialized(params), z >= 15 && z <= 18)
  }
}
assert.equal(serialized({ url: new URL('https://other.invalid/tiles/17/1/1.png'), sameOrigin: false }), false)
assert.equal(serialized({ url: new URL('https://campus.test/17/1/1.png'), sameOrigin: true }), false)
assert.equal(tiles[0].handler, 'CacheFirst')
assert.equal(tiles[0].options.expiration.maxEntries, 260)
assert.deepEqual(tiles[0].options.cacheableResponse.statuses, [200])
// A missing asset gets index.html with status 200 (single-page-application fallback),
// so the tile cache must also require an image content type before storing a response.
const tileGate = tiles[0].options.plugins?.find(p => p.cacheWillUpdate)
assert(tileGate, 'Tile cache must reject non-image 200 responses')
const gate = vm.runInNewContext(`(${tileGate.cacheWillUpdate.toString()})`)
const spaFallback = new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
assert.equal(await gate({ response: spaFallback }), null, 'HTML fallback must not be cached as a tile')
const tilePng = new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } })
assert.equal(await gate({ response: tilePng }), tilePng, 'PNG tiles must still be cached')
const snapshotURL = new URL('https://campus.test/snapshots/campus.json')
assert(snapshots[0].urlPattern({ url: snapshotURL, sameOrigin: true }))
assert(!snapshots[0].urlPattern({ url: snapshotURL, sameOrigin: false }))
const fallbackPlugin = snapshots[0].options.plugins.find(p => p.cachedResponseWillBeUsed)
const fallback = await fallbackPlugin.cachedResponseWillBeUsed({ cachedResponse: Response.json({ schema: 1, data: [] }) })
assert.equal(fallback.headers.get('X-SSN-Snapshot-Source'), 'sw-cache')
assert.equal(snapshots[0].options.expiration.maxAgeSeconds, 60)
const versionURL = new URL('/data/version.json', snapshotURL)
const payloadURL = new URL('/data/snapshot.' + 'a'.repeat(64) + '.json', snapshotURL)
const ruleFor = url => snapshots.find(rule => rule.urlPattern({ url, sameOrigin: true }))
const pointerRule = ruleFor(versionURL)
assert.equal(pointerRule.handler, 'NetworkFirst')
assert.equal(pointerRule.options.fetchOptions.cache, 'no-cache')
assert.equal(pointerRule.options.expiration.maxEntries, 1)
const cachedPointer = await pointerRule.options.plugins[0].cachedResponseWillBeUsed({ cachedResponse: Response.json({ sequence: 1 }) })
assert.equal(cachedPointer.headers.get('X-SSN-Snapshot-Source'), 'sw-cache')
const immutableRule = ruleFor(payloadURL)
assert.equal(immutableRule.handler, 'CacheFirst')
assert.equal(immutableRule.options.expiration.maxEntries, 2)
// A missing payload gets index.html with status 200 (single-page-application fallback), so
// the immutable payload cache must also require JSON before it stores a response.
const payloadGate = immutableRule.options.plugins?.find(p => p.cacheWillUpdate)
assert(payloadGate, 'Snapshot payload cache must reject non-JSON 200 responses')
const jsonGate = vm.runInNewContext(`(${payloadGate.cacheWillUpdate.toString()})`)
assert.equal(await jsonGate({ response: spaFallback }), null, 'HTML fallback must not be cached as a snapshot payload')
const payloadJson = new Response('{"schemaVersion":1}', { status: 200, headers: { 'Content-Type': 'application/json' } })
assert.equal(await jsonGate({ response: payloadJson }), payloadJson, 'JSON payloads must still be cached')
assert.equal(ruleFor(new URL('/data/graph.json', snapshotURL)).handler, 'StaleWhileRevalidate')
const built = readFileSync(new URL('../.cloudflare/output/v1/workers/default/assets/sw.js', import.meta.url), 'utf8')
assert.match(built, /campus-menu-photos-v1/, 'Menu photos need an on-demand offline cache')
assert.doesNotMatch(built, /url:\s*["']\/?menus\//, 'Menu photos must stay out of the precache manifest')
assert.match(built, /campus-event-posters-v1/, 'Event posters need an on-demand offline cache')
assert.doesNotMatch(built, /url:\s*["']\/?posters\//, 'Event posters must stay out of the precache manifest')
const fontEntries = [...built.matchAll(/url:\s*["']\/?(fonts\/[^"']+\.woff2)["']/g)].map(([, path]) => path).sort()
assert.deepEqual(fontEntries, ['fonts/inter-italic.woff2', 'fonts/inter.woff2', 'fonts/jetbrains-mono.woff2', 'fonts/space-grotesk.woff2'])
assert.doesNotMatch(built, /fonts\.(?:googleapis|gstatic)\.com/)
assert.doesNotMatch(built, /url:\s*["']\/?tiles\//, 'Runtime tiles must not be precached')
assert.doesNotMatch(built, /url:\s*["']\/?data\/(?:version|snapshot\.[a-f0-9]{64})\.json["']/)

const handlers = {}, store = new Map()
const guards = readFileSync(new URL('../src/pwa/updateGuards.js', import.meta.url), 'utf8')
  .replace('export function watchCampusWorker', 'function watchCampusWorker')
let reloads = 0, prevented = 0
const context = { window: { addEventListener: (name, cb) => { handlers[name] = cb },
  location: { reload: () => reloads++ } }, navigator: {}, Date,
  sessionStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) } }
vm.runInNewContext(guards, context)
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1)
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1, 'second failure must reach the error boundary')
context.sessionStorage.getItem = () => { throw new Error('storage blocked') }
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1)
console.log('PASS: self-contained serialized tile matcher (726 cases), snapshot fallback provenance/TTL, guarded preload recovery')

const navigationHandlers = {}, workerHandlers = {}
let updateReloads = 0, notices = 0, probes = 0, selected = 0, reply
const serviceWorker = { controller: null, addEventListener: (name, callback) => { workerHandlers[name] = callback } }
const document = { visibilityState: 'visible', addEventListener: (name, callback) => { navigationHandlers[name] = callback },
  getElementById: () => notices, createElement: () => ({ setAttribute() {} }), body: { append() { notices++ } } }
const registration = { waiting: null, addEventListener() {}, update: async () => {} }
vm.runInNewContext(guards + '\nwatchCampusWorker(registration)', {
  window: { addEventListener: (name, callback) => { navigationHandlers[name] = callback },
    location: { reload: () => updateReloads++ } }, navigator: { serviceWorker }, document, registration, Date,
  MessageChannel: class { constructor() { this.port1 = { close() {} }; this.port2 = this.port1 } },
  sessionStorage: { getItem: () => null, setItem() {} },
})
serviceWorker.controller = { postMessage(_message, [port]) { probes++; reply = port } }
workerHandlers.controllerchange()
assert.equal(updateReloads, 0, 'initial installation must not reload')
navigationHandlers['campus:navigation-state']({ detail: { active: true } })
registration.waiting = { postMessage() { selected++ } }
navigationHandlers.visibilitychange()
assert.equal(notices, 1, 'a waiting update is announced during navigation')
assert.equal(probes, 0, 'navigation blocks update activation')
assert.equal(updateReloads, 0, 'worker upgrade must preserve active navigation')
navigationHandlers['campus:navigation-state']({ detail: { active: false } })
assert.equal(updateReloads, 0, 'ending navigation leaves the update waiting')
navigationHandlers.visibilitychange()
assert.equal(probes, 1, 'the next idle foreground checks its controller')
reply.onmessage({ data: { type: 'UNKNOWN' } })
assert.equal(selected, 0, 'an unrelated reply must not activate a worker')
reply.onmessage({ data: { type: 'SSN_GUARDED_UPDATE' } })
assert.equal(selected, 1)
serviceWorker.controller = registration.waiting
workerHandlers.controllerchange()
assert.equal(updateReloads, 1, 'idle foreground reloads once after activation')
workerHandlers.controllerchange()
assert.equal(updateReloads, 1)
console.log('PASS: worker first-install, nonblocking waiting update, navigation-safe foreground handoff')

const lazyHandlers = {}
let lazyReloads = 0
vm.runInNewContext(guards, {
  window: { addEventListener: (name, callback) => { lazyHandlers[name] = callback },
    location: { reload: () => lazyReloads++ } }, Date,
  sessionStorage: { getItem: () => null, setItem() {} },
})
lazyHandlers['campus:navigation-state']({ detail: { active: true } })
lazyHandlers['vite:preloadError']({ preventDefault() {} })
assert.equal(lazyReloads, 0, 'missing lazy chunk must preserve active navigation')
lazyHandlers['campus:navigation-state']({ detail: { active: false } })
assert.equal(lazyReloads, 1, 'missing lazy chunk reloads after navigation')
