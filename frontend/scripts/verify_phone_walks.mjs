// Whole walks on an emulated phone: noisy GPS, wrong turns, signal gaps, no
// internet, and compass events in both screen directions. It cannot replace a
// real phone: sensor quality, battery and sunlight still need a campus visit.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'
import { encodeSnapshot } from './export_snapshot.mjs'
import { controlGps, startTracking, fix, mapView } from './fixtures/phoneGps.mjs'

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'walks', record: () => {}, onError: error => errors.push(error) })
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
  args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
})
// Start with every road open; the fixture closes one.
const open = await (await fetch(fixture.origin + '/data/' + fixture.version().file)).json()
for (const road of open.closures.data) road.closed = false
const { pointer, bytes } = encodeSnapshot(open, 10)
fixture.overridePayload(pointer.file, bytes)
fixture.overrideVersion(JSON.stringify(pointer))
const LAT = 110574, LNG = 108570
const metres = (a, b) => Math.hypot((a[0] - b[0]) * LAT, (a[1] - b[1]) * LNG)
const every = (path, step) => path.slice(1).flatMap((end, i) => {
  const from = [path[i].lat, path[i].lng], to = [end.lat, end.lng], count = Math.max(1, Math.round(metres(from, to) / step))
  return Array.from({ length: count }, (_, n) => from.map((value, axis) => value + (to[axis] - value) * (n + 1) / count))
})
// The same "random" GPS error on every run. Real error drifts, so it is smoothed.
const noise = (seed, size) => {
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5
  let drift = [0, 0]
  return ([lat, lng]) => {
    drift = drift.map(value => value * 0.8 + random() * size)
    return [lat + drift[0] / LAT, lng + drift[1] / LNG]
  }
}

async function walk(name, { from, to, device = 'Pixel 5', viewport }, test) {
  const context = await browser.newContext({ ...devices[device], ...(viewport && { viewport }), permissions: ['geolocation'], serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    await controlGps(context)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(name + ': ' + error.message))
    page.setDefaultTimeout(10000)
    await page.clock.install()
    await page.goto(fixture.origin)
    const search = page.getByRole('textbox', { name: 'Search campus' })
    await search.waitFor()
    await startTracking(page)
    await fix(page, from, 8)
    await search.fill(to)
    await search.press('Enter')
    await page.locator('.location-card').filter({ hasText: to }).first().getByRole('button', { name: 'Directions' }).click()
    await page.locator('.preview-collapsed-start-btn:not([disabled])').click()
    await page.locator('.nav-exit-btn').waitFor()
    await page.clock.runFor(1000)
    const at = async (point, accuracy = 10, ms = 2000) => { await fix(page, point, accuracy); await page.clock.runFor(ms) }
    const arrived = () => page.locator('.arrival-card').count()
    const offRoute = () => page.getByText(/Off route/).count()
    await test({ page, context, at, arrived, offRoute, view: () => mapView(page) })
    console.log('PASS', name)
  } finally { await context.close() }
}

const GATE = [12.75137, 80.204085], SPINE = [12.75135, 80.2010], ADMIN = [12.751549, 80.19531]
const jobs = []
const noisyWalk = (label, trip, seed, size, accuracy) => jobs.push([label, trip, async ({ at, arrived, offRoute, view }) => {
  const { path } = await view(), shake = noise(seed, size)
  const points = every(path, 4)
  for (const [i, point] of points.entries()) {
    await at(shake(point), accuracy)
    assert.equal(await offRoute(), 0, `${label}: ordinary GPS error was called off route at step ${i} of ${points.length}`)
    if (await arrived()) {
      assert.ok(metres(point, points.at(-1)) < 60, `${label}: arrived ${Math.round(metres(point, points.at(-1)))} m early`)
      return
    }
  }
  await at(points.at(-1), accuracy)
  assert.equal(await arrived(), 1, label + ': reached the place but never said so')
}])
noisyWalk('Main Gate to CSE, normal GPS', { from: GATE, to: 'CSE' }, 11, 6, 10)
noisyWalk('Main Gate to Central Library, poor GPS', { from: GATE, to: 'Central Library' }, 23, 14, 25)
noisyWalk('Admin Block to Main Canteen, small phone', { from: ADMIN, to: 'Main Canteen', device: 'iPhone SE' }, 37, 8, 12)
noisyWalk('Main Gate to Admin Block, landscape', { from: GATE, to: 'Admin Block', device: 'Pixel 5 landscape' }, 51, 8, 12)

jobs.push(['Wrong turn gives a new route, with no internet', { from: SPINE, to: 'Admin Block' }, async ({ context, at, arrived, view }) => {
  await context.setOffline(true)
  const first = await view()
  // Walk away from the destination, back towards the gate.
  const away = every([{ lat: SPINE[0], lng: SPINE[1] }, { lat: GATE[0], lng: GATE[1] }], 5)
  for (const point of away.slice(0, 30)) await at(point)
  const second = await view()
  assert.notDeepEqual(second.path, first.path, 'Walking the wrong way never changed the route')
  for (const point of every(second.path, 5)) { await at(point); if (await arrived()) return }
  assert.fail('The new route never reached the place')
}])
jobs.push(['Signal gap between buildings', { from: GATE, to: 'CSE' }, async ({ page, at, arrived, offRoute, view }) => {
  const points = every((await view()).path, 5)
  const third = Math.floor(points.length / 3)
  for (const point of points.slice(0, third)) await at(point)
  await page.clock.runFor(45000)
  for (const point of points.slice(third + 10)) {
    await at(point)
    assert.equal(await offRoute(), 0, 'Coming back from a signal gap on the route was called off route')
    if (await arrived()) return
  }
  assert.fail('No arrival after the signal gap')
}])
// Facing north-east, the map must agree whichever way the phone is held.
const turned = (value, target) => Math.abs(((value - target) % 360 + 540) % 360 - 180)
const compass = (label, device, event) => jobs.push([label, { from: SPINE, to: 'Admin Block', device }, async ({ page, at, view }) => {
  for (let i = 0; i < 12; i++) {
    await page.evaluate(({ alpha, webkit, absolute, angle }) => {
      Object.defineProperty(screen.orientation, 'angle', { configurable: true, value: angle })
      const reading = new DeviceOrientationEvent('deviceorientationabsolute', { alpha, beta: 40, gamma: 0, absolute })
      if (webkit != null) Object.defineProperty(reading, 'webkitCompassHeading', { value: webkit })
      window.dispatchEvent(reading)
    }, event)
    await at(SPINE, 6, 500)
  }
  const { bearing } = await view()
  if (event.ignored) assert.ok(turned(bearing, 0) < 5, `${label}: map left north-up for ${bearing}`)
  else assert.ok(turned(bearing, 315) < 15, `${label}: map bearing ${bearing}, expected about 315`)
}])
compass('Compass, upright phone', 'Pixel 5', { alpha: 315, absolute: true, angle: 0 })
compass('Compass, phone on its side', 'Pixel 5 landscape', { alpha: 45, absolute: true, angle: 90 })
compass('Compass, phone on its other side', 'Pixel 5 landscape', { alpha: 225, absolute: true, angle: 270 })
compass('Compass, iPhone on its side', 'Pixel 5 landscape', { alpha: 5, webkit: 315, absolute: false, angle: 90 })
compass('Compass without true north is ignored', 'Pixel 5', { alpha: 315, absolute: false, angle: 0, ignored: true })

const only = new RegExp(process.argv[2] || '.')
const queue = jobs.filter(job => only.test(job[0]))
const failed = []
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) {
    const job = queue.shift()
    try { await walk(...job) } catch (error) { failed.push(job[0]); console.log('FAIL', job[0], error.message.split('\n').slice(0, 4).join(' | ')) }
  }
}))
await browser.close()
await fixture.close()
assert.deepEqual(errors, [])
assert.deepEqual(failed, [])
console.log('PASS: noisy walks, wrong turn offline, signal gap and compass direction on emulated phones.')
