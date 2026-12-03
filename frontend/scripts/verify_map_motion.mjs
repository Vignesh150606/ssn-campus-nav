/**
 * Browser check for map/steadyMotion.js: the route must stay on the map during a
 * real two-finger pinch and while the bearing turns. Uses the installed Leaflet,
 * leaflet-rotate, src/index.css and src/map/steadyMotion.js. No build needed.
 *
 * Needs Playwright (PLAYWRIGHT_MODULE_PATH) and Chrome, like the network budget.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const root = new URL('../', import.meta.url)
const MAX_OFFSET_PX = 3

const mapView = await readFile(new URL('src/components/MapView.jsx', root), 'utf8')
assert.match(mapView, /^installSteadyMotion\(L\)/m, 'MapView must install map/steadyMotion.js')

const files = {
  '/leaflet.js': 'node_modules/leaflet/dist/leaflet-src.js',
  '/leaflet.css': 'node_modules/leaflet/dist/leaflet.css',
  '/leaflet-rotate.js': 'node_modules/leaflet-rotate/dist/leaflet-rotate-src.js',
  '/index.css': 'src/index.css',
  '/steadyMotion.js': 'src/map/steadyMotion.js',
  '/campusBasemap.json': 'src/map/campusBasemap.json',
}
const page$ = fix => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/leaflet.css"><link rel="stylesheet" href="/index.css">
<style>html,body{margin:0}#map{width:390px;height:760px}</style><div id="map"></div>
<script src="/leaflet.js"></script><script src="/leaflet-rotate.js"></script>
<script type="module">
  import { installSteadyMotion } from '/steadyMotion.js'
  import basemap from '/campusBasemap.json' with { type: 'json' }
  ${fix ? 'installSteadyMotion(L)' : ''}
  const map = L.map('map', { center: [12.751, 80.196], zoom: 17, rotate: true, bearing: 0, touchRotate: false, zoomControl: false })
  map.touchGestures?.disable() // as MapView does
  const start = L.latLng(12.7511, 80.1961), end = L.latLng(12.7515, 80.1967)
  const line = L.polyline([start, end], { color: '#1967D2' }).addTo(map)
  const dot = (latlng, className) => L.marker(latlng, { icon: L.divIcon({ className, iconSize: [2, 2] }) }).addTo(map)
  const markers = { place: dot(start, 'place'), walker: dot(start, 'user-marker-icon') }
  // Screen distance between the first vertex of the route and a marker at the same coordinate.
  const offset = name => {
    const v = line._path.getPointAtLength(0), m = line._path.getScreenCTM(), r = markers[name]._icon.getBoundingClientRect()
    return Math.hypot(v.x * m.a + v.y * m.c + m.e - r.left - r.width / 2, v.x * m.b + v.y * m.d + m.f - r.top - r.height / 2)
  }
  // Screen distance between the drawn end of the route and where its last coordinate belongs.
  const endError = latlng => {
    const v = line._path.getPointAtLength(line._path.getTotalLength()), m = line._path.getScreenCTM(), p = map.latLngToContainerPoint(latlng)
    return Math.hypot(v.x * m.a + v.y * m.c + m.e - p.x, v.x * m.b + v.y * m.d + m.f - p.y)
  }
  const walkerGap = () => {
    const a = markers.place._icon.getBoundingClientRect(), b = markers.walker._icon.getBoundingClientRect()
    return Math.hypot(a.left - b.left, a.top - b.top)
  }
  window.t = {
    offset, walkerGap, zoom: () => map.getZoom(), bearing: () => map.getBearing(),
    // Pin a marker to the ground under a screen point; slip() is how far it has moved from a point.
    hold(x, y) { markers.held?.remove(); markers.held = dot(map.containerPointToLatLng([x, y]), 'held') },
    slip(x, y) { const r = markers.held._icon.getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y) },
    reset(bearing) { map.setBearing(bearing); map.setView([12.751, 80.196], 17, { animate: false }); line.setLatLngs([start, end]) },
    compass: bearing => map.setBearing(bearing),
    prepareCampusDrag({ zoom, height, bearing }) {
      const [south, west, north, east] = basemap.bounds
      const bounds = L.latLngBounds([[south, west], [north, east]])
      map.options.maxBoundsViscosity = 1
      map.setMaxBounds(bounds)
      map.setView(bounds.getCenter(), zoom === 'min' ? basemap.minZoom : zoom, { animate: false })
      map.getContainer().style.height = height + 'px'
      map.invalidateSize()
      map.setBearing(bearing)
      return {
        zoom: map.getZoom(),
        height: map.getSize().y,
        campusHeight: map.project(bounds.getSouthEast()).y - map.project(bounds.getNorthWest()).y,
      }
    },
    gpsTick: () => line.setLatLngs([start, [12.7516, 80.1968]]),
    // A +/- zoom with a GPS fix landing mid-animation: route redraw plus camera follow.
    // The follow aims 160 px down the screen, so the ground should only slide up to it.
    zoomTick: (bearing, direction) => new Promise(resolve => {
      window.t.reset(bearing)
      const height = () => markers.place._icon.getBoundingClientRect().top
      setTimeout(() => {
        let target, midZoom, route = 0, walker = 0, thrownBack = 0, last = height()
        const t0 = performance.now()
        direction > 0 ? map.zoomIn() : map.zoomOut()
        const frame = () => {
          const elapsed = performance.now() - t0
          if (!target && elapsed > 90) {
            midZoom = !!map._animatingZoom
            target = map.containerPointToLatLng([195, 540])
            window.t.gpsTick()
            map.panTo(target, { animate: true, duration: 0.65, easeLinearity: 0.5, noMoveStart: true })
          }
          route = Math.max(route, offset('place'))
          walker = Math.max(walker, walkerGap())
          const now = height()
          if (target) thrownBack = Math.max(thrownBack, now - last)
          last = now
          if (elapsed < 1400) return requestAnimationFrame(frame)
          const arrived = map.latLngToContainerPoint(target)
          resolve({ midZoom, route, walker, thrownBack, short: Math.hypot(arrived.x - 195, arrived.y - 380), end: endError([12.7516, 80.1968]) })
        }
        requestAnimationFrame(frame)
      }, 500)
    }),
    turn: bearing => new Promise(resolve => {
      let place = 0, walker = 0
      const t0 = performance.now()
      map.setBearing(bearing)
      const frame = () => {
        place = Math.max(place, offset('place')); walker = Math.max(walker, offset('walker'))
        if (performance.now() - t0 < 700) return requestAnimationFrame(frame)
        resolve({ place, walker, bearing: map.getBearing(), turning: map.getContainer().classList.contains('map-turning') })
      }
      requestAnimationFrame(frame)
    }),
  }
</script>`

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://local').pathname
  if (path === '/' || path === '/unfixed') {
    response.writeHead(200, { 'content-type': 'text/html' })
    return response.end(page$(path === '/'))
  }
  if (!files[path]) { response.writeHead(404); return response.end() }
  const type = { '.css': 'text/css', '.json': 'application/json' }[extname(path)] || 'text/javascript'
  response.writeHead(200, { 'content-type': type })
  response.end(await readFile(new URL(files[path], root)))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
let browser

async function open(path) {
  const context = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(base + path)
  await page.waitForFunction(() => window.t)
  return { context, page, errors, cdp: await context.newCDPSession(page) }
}

// Spread two real touch points, run `during` with the fingers still down, return the route offset.
async function pinch({ page, cdp }, during) {
  await page.evaluate(() => window.t.reset(40))
  await page.waitForTimeout(500)
  const touch = (type, spread) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: spread ? [{ x: 195 - spread, y: 380, id: 1 }, { x: 195 + spread, y: 380, id: 2 }] : [],
  })
  await touch('touchStart', 40)
  for (let spread = 52; spread <= 100; spread += 12) { await touch('touchMove', spread); await page.waitForTimeout(40) }
  assert.ok(await page.evaluate(() => window.t.zoom()) > 17.8, 'the synthetic pinch did not zoom the map')
  if (during) await page.evaluate(during)
  await page.waitForTimeout(600)
  const held = await page.evaluate(() => window.t.offset('place'))
  await touch('touchEnd')
  await page.waitForTimeout(600)
  const released = await page.evaluate(() => window.t.offset('place'))
  return { held, released }
}

// Pinch away from the screen centre, dragging while spreading, on a map at `bearing`.
// Returns how far the ground first under the fingers strays from their midpoint.
// The spread exactly doubles, so the release lands on a whole zoom level and nothing snaps.
async function anchoredPinch({ page, cdp }, bearing, turnTo) {
  await page.evaluate(value => window.t.reset(value), bearing)
  await page.waitForTimeout(500)
  let x = 110, y = 250
  const touch = (type, spread) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: spread ? [{ x: x - spread, y, id: 1 }, { x: x + spread, y, id: 2 }] : [],
  })
  const slip = () => page.evaluate(([px, py]) => window.t.slip(px, py), [x, y])
  await page.evaluate(([px, py]) => window.t.hold(px, py), [x, y])
  await touch('touchStart', 50)
  let held = 0, walker = 0
  for (const spread of [60, 70, 80, 90, 100]) {
    if (spread === 80 && turnTo !== undefined) {
      await page.evaluate(value => window.t.compass(value), turnTo)
      await page.waitForTimeout(400)
    }
    x += 6
    y += 9
    await touch('touchMove', spread)
    await page.waitForTimeout(80)
    held = Math.max(held, await slip())
    walker = Math.max(walker, await page.evaluate(() => window.t.walkerGap()))
  }
  assert.ok(await page.evaluate(() => window.t.zoom()) > 17.8, 'the synthetic pinch did not zoom the map')
  await touch('touchEnd')
  await page.waitForTimeout(600)
  return { held, walker, released: await slip() }
}

const onRoute = (value, label) => assert.ok(value <= MAX_OFFSET_PX, `${label}: route is ${Math.round(value)} px off`)
const underFingers = (value, label) => assert.ok(value <= MAX_OFFSET_PX, `${label}: ground under the fingers moved ${Math.round(value)} px`)

async function campusDrag({ page, cdp }, dx, dy, pause = 0) {
  const x = 195, y = 235
  const send = (type, px, py) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }],
  })
  await page.evaluate(([px, py]) => window.t.hold(px, py), [x, y])
  await send('touchStart', x, y)
  for (let step = 1; step <= 6; step++) {
    await send('touchMove', x + dx * step / 6, y + dy * step / 6)
    if (pause) await page.waitForTimeout(pause)
  }
  const held = await page.evaluate(([px, py]) => window.t.slip(px, py), [x, y])
  await send('touchEnd')
  await page.waitForTimeout(650)
  const released = await page.evaluate(([px, py]) => window.t.slip(px, py), [x, y])
  return { held, released }
}

try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome' })
  for (const config of [
    { zoom: 'min', height: 473, bearing: 0 },
    { zoom: 16, height: 582, bearing: 0 },
    { zoom: 16, height: 582, bearing: 0.0001 },
    { zoom: 16, height: 582, bearing: 359.9999 },
  ]) {
    const browse = await open('/')
    try {
      await browse.page.evaluate(() => window.t.reset(140))
      await browse.page.waitForFunction(() => Math.abs(window.t.bearing() - 140) < 0.000001)
      const viewport = await browse.page.evaluate(options => window.t.prepareCampusDrag(options), config)
      await browse.page.waitForFunction(bearing => Math.abs(window.t.bearing() - bearing) < 0.000001, config.bearing)
      const label = `campus overview at zoom ${viewport.zoom}, height ${viewport.height}, bearing ${config.bearing}`
      assert.ok(viewport.height > viewport.campusHeight, label + ': the campus must already fit vertically')
      const dragSpeeds = config.zoom === 16 && config.bearing === 0 ? [0, 70] : [0]
      for (const pause of dragSpeeds) {
        const vertical = await campusDrag(browse, 0, 150, pause)
        const dragLabel = label + (pause ? ', slow drag' : ', fast drag')
        console.log(`${dragLabel}: ${Math.round(vertical.held)} px during drag, ${Math.round(vertical.released)} px after release`)
        assert.ok(vertical.held <= MAX_OFFSET_PX && vertical.released <= MAX_OFFSET_PX,
          dragLabel + ': the map must not slide away and snap back')
      }
      const horizontal = await campusDrag(browse, 42, 0)
      assert.ok(horizontal.held >= 20 && horizontal.released >= 20, label + ': the map must still pan where it has room')
      assert.deepEqual(browse.errors, [])
    } finally {
      await browse.context.close()
    }
  }

  const fixed = await open('/')
  for (const [label, during] of [
    ['pinch', null],
    ['pinch + compass turn', () => window.t.compass(46)],
    ['pinch + GPS route update', () => window.t.gpsTick()],
  ]) {
    const { held, released } = await pinch(fixed, during)
    onRoute(held, label + ' (fingers down)')
    onRoute(released, label + ' (released)')
  }
  for (const [bearing, turnTo] of [[0], [140], [250], [140, 175]]) {
    const label = `pinch at bearing ${bearing}` + (turnTo === undefined ? '' : ` turning to ${turnTo}`)
    const { held, walker, released } = await anchoredPinch(fixed, bearing, turnTo)
    underFingers(held, label + ' (fingers down)')
    assert.ok(walker <= MAX_OFFSET_PX, `${label}: walker dot lagged ${Math.round(walker)} px`)
    underFingers(released, label + ' (released)')
  }
  for (const [from, to] of [[0, 90], [350, 10]]) {
    await fixed.page.evaluate(bearing => window.t.reset(bearing), from)
    await fixed.page.waitForTimeout(500)
    const result = await fixed.page.evaluate(bearing => window.t.turn(bearing), to)
    onRoute(result.place, `turn ${from} to ${to}, place marker`)
    onRoute(result.walker, `turn ${from} to ${to}, walker dot`)
    assert.ok(Math.abs(result.bearing - to) < 0.01, `turn ${from} to ${to} ended at ${result.bearing}`)
    assert.equal(result.turning, false, 'map-turning must clear after a turn')
  }
  for (const [bearing, direction] of [[0, 1], [0, -1], [140, 1], [140, -1]]) {
    const label = `zoom ${direction > 0 ? 'in' : 'out'} at bearing ${bearing} with a GPS fix`
    const result = await fixed.page.evaluate(args => window.t.zoomTick(...args), [bearing, direction])
    assert.ok(result.midZoom, `${label}: the fix did not land during the zoom animation`)
    onRoute(result.route, label)
    assert.ok(result.walker <= MAX_OFFSET_PX, `${label}: walker dot ran ${Math.round(result.walker)} px from the map`)
    assert.ok(result.end <= MAX_OFFSET_PX, `${label}: new route end was drawn ${Math.round(result.end)} px off`)
    assert.ok(result.thrownBack <= 2 * MAX_OFFSET_PX, `${label}: view thrown back ${Math.round(result.thrownBack)} px`)
    assert.ok(result.short <= MAX_OFFSET_PX, `${label}: camera follow ended ${Math.round(result.short)} px short`)
  }
  assert.deepEqual(fixed.errors, [])
  await fixed.context.close()

  // Control: without the fix the same pinch must lose the route, or this check proves nothing.
  const unfixed = await open('/unfixed')
  const { held } = await pinch(unfixed, () => window.t.gpsTick())
  console.log('control (no fix): route ' + Math.round(held) + ' px off during pinch + GPS update')
  assert.ok(held > 4 * MAX_OFFSET_PX, `control did not reproduce the pinch fault (${Math.round(held)} px); revisit steadyMotion.js`)
  const rotated = await anchoredPinch(unfixed, 140)
  console.log('control (no fix): ground under the fingers moved ' + Math.round(rotated.held) + ' px on a rotated map')
  assert.ok(rotated.held > 4 * MAX_OFFSET_PX, `control did not reproduce the rotated pinch jump (${Math.round(rotated.held)} px); revisit steadyMotion.js`)
  const zoomed = await unfixed.page.evaluate(() => window.t.zoomTick(0, 1))
  console.log(`control (no fix): zoom + GPS fix left the route ${Math.round(zoomed.route)} px off, threw the view back ${Math.round(zoomed.thrownBack)} px, follow ended ${Math.round(zoomed.short)} px short`)
  assert.ok(zoomed.midZoom && [zoomed.route, zoomed.thrownBack, zoomed.short].every(value => value > 4 * MAX_OFFSET_PX),
    'control did not reproduce the zoom + GPS fault; revisit steadyMotion.js')
  await unfixed.context.close()

  console.log('PASS: route stays on the map through pinch (with compass and GPS updates), turns, and +/- zoom with a GPS fix; pinching a rotated map holds the ground under the fingers; unfixed controls reproduce the faults')
} finally {
  await browser?.close()
  server.close()
}
