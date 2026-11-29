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
    const url = new URL(`https://tile.openstreetmap.org/${z}/${x + dx}/${y + dy}.png`)
    assert.equal(serialized({ url }), isCampusTile(url))
  }
}
assert.equal(serialized({ url: new URL('https://other.invalid/17/1/1.png') }), false)
const snapshotURL = new URL('https://campus.test/snapshots/campus.json')
assert(snapshots[0].urlPattern({ url: snapshotURL, sameOrigin: true }))
assert(!snapshots[0].urlPattern({ url: snapshotURL, sameOrigin: false }))
const fallbackPlugin = snapshots[0].options.plugins.find(p => p.cachedResponseWillBeUsed)
const fallback = await fallbackPlugin.cachedResponseWillBeUsed({ cachedResponse: Response.json({ schema: 1, data: [] }) })
assert.equal(fallback.headers.get('X-SSN-Snapshot-Source'), 'sw-cache')
assert.equal(snapshots[0].options.expiration.maxAgeSeconds, 60)

const handlers = {}, store = new Map()
let reloads = 0, prevented = 0
const context = { window: { addEventListener: (name, cb) => { handlers[name] = cb },
  location: { reload: () => reloads++ } }, navigator: {}, Date,
  sessionStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) } }
vm.runInNewContext(readFileSync(new URL('../src/pwa/updateGuards.js', import.meta.url), 'utf8'), context)
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1)
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1, 'second failure must reach the error boundary')
context.sessionStorage.getItem = () => { throw new Error('storage blocked') }
handlers['vite:preloadError']({ preventDefault: () => prevented++ })
assert.equal(reloads, 1); assert.equal(prevented, 1)
console.log('PASS: self-contained serialized tile matcher (726 cases), snapshot fallback provenance/TTL, guarded preload recovery')

const navigationHandlers = {}, workerHandlers = {}
let updateReloads = 0
vm.runInNewContext(readFileSync(new URL('../src/pwa/updateGuards.js', import.meta.url), 'utf8'), { window: { addEventListener: (name, callback) => { navigationHandlers[name] = callback },
  location: { reload: () => updateReloads++ } }, navigator: { serviceWorker: { controller: null,
  addEventListener: (name, callback) => { workerHandlers[name] = callback } } },
  document: { addEventListener() {} }, Date,
  sessionStorage: { getItem: () => null, setItem() {} } })
workerHandlers.controllerchange()
assert.equal(updateReloads, 0, 'initial installation must not reload')
navigationHandlers['campus:navigation-state']({ detail: { active: true } })
workerHandlers.controllerchange()
assert.equal(updateReloads, 0, 'worker upgrade must preserve active navigation')
navigationHandlers['vite:preloadError']({ preventDefault() {} })
assert.equal(updateReloads, 0, 'missing lazy chunk must also preserve active navigation')
navigationHandlers['campus:navigation-state']({ detail: { active: false } })
assert.equal(updateReloads, 1, 'worker upgrade reloads once after navigation ends')
workerHandlers.controllerchange()
assert.equal(updateReloads, 1)
console.log('PASS: worker first-install; worker and missing-chunk reloads defer until navigation ends, once')
