import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'
import { controlGps, startTracking, fix, mapView } from './fixtures/phoneGps.mjs'
import { encodeSnapshot } from './export_snapshot.mjs'

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'fest', record: () => {}, onError: e => errors.push(e) })
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
  args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
})
const initial = await (await fetch(fixture.origin + '/data/' + fixture.version().file)).json()
let sequence = 10
function publish(road, name, seq = ++sequence) {
  const data = structuredClone(initial)
  for (const entry of data.closures.data) entry.closed = entry.id === road
  if (name) data.schedule.data[0].name = name
  const { pointer, bytes } = encodeSnapshot(data, seq)
  fixture.overridePayload(pointer.file, bytes)
  fixture.overrideVersion(JSON.stringify(pointer))
}

async function check(id, test) {
  const context = await browser.newContext({
    ...devices['Pixel 5'], viewport: { width: 320, height: 568 }, colorScheme: 'dark',
    permissions: ['geolocation'], serviceWorkers: 'block', reducedMotion: 'reduce',
  })
  try {
    publish()
    await controlGps(context)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.name))
    page.setDefaultTimeout(6000)
    await page.clock.install()
    const input = page.getByRole('textbox', { name: 'Search campus' })
    async function open() {
      await page.goto(fixture.origin)
      await input.waitFor()
      await startTracking(page)
    }
    async function preview() {
      await input.fill('CSE')
      await page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
      await page.locator('.preview-collapsed-start-btn').waitFor()
    }
    async function walk() {
      await preview()
      await page.locator('.preview-collapsed-start-btn:not([disabled])').click()
      await page.locator('.nav-exit-btn').waitFor()
      await page.clock.runFor(1000)
    }
    await test({ page, input, open, preview, walk })
    assert.deepEqual(errors, [])
    console.log('PASS', id)
  } finally { await context.close() }
}

try {
  await check('F01', async ({ page, open, preview }) => {
    publish('seg_main_spine')
    await open()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ssn_campus_static_snapshot_refresh_v1'))?.savedAt)
    await preview()
    await page.clock.runFor(500)
    assert.ok(await page.locator('.preview-collapsed-start-btn').isDisabled(), 'Closed route still offers Start')
    await page.getByRole('status').filter({ hasText: 'No open route' }).waitFor()
  })
  await check('F02', async ({ page, open, walk }) => {
    await open()
    await fix(page, [12.75137, 80.204085], 5)
    await walk()
    const before = (await mapView(page)).path
    const change = async road => {
      publish(road)
      const loaded = page.waitForResponse(r => r.url().includes('/data/snapshot.'))
      await page.clock.fastForward(150000)
      await loaded
      await page.clock.runFor(1000)
    }
    await change('seg_ladies_hostel')
    assert.notDeepEqual((await mapView(page)).path, before, 'The active route ignored the detour')
    await page.getByRole('status').filter({ hasText: /Road closure/ }).first().waitFor()
    await change('seg_main_spine')
    await page.getByRole('alert').filter({ hasText: /No open route/ }).waitFor()
    assert.equal(await page.locator('.nav-exit-btn').count(), 0, 'Unsafe guidance still running')
    assert.equal((await mapView(page)).path.length, 0)
  })
  await check('F03', async ({ page, open, walk }) => {
    await open()
    await fix(page, [12.75135, 80.2010], 5)
    await walk()
    const { path, end } = await mapView(page)
    const arrival = page.locator('.arrival-card')
    for (const { lat, lng } of path) {
      if (Math.hypot((lat - end[0]) * 111200, (lng - end[1]) * 108400) < 60) break
      await fix(page, [lat, lng], 5)
      await page.clock.runFor(300)
    }
    const previous = await page.locator('.nav-bottom-row-collapsed').innerText()
    await fix(page, end, 150)
    await page.clock.runFor(600)
    assert.equal(await arrival.count(), 0, 'One weak GPS jump ended the trip')
    assert.equal(await page.locator('.nav-bottom-row-collapsed').innerText(), previous)
    await fix(page, end, 5)
    await arrival.waitFor()
  })
  await check('F04', async ({ page, open, walk }) => {
    await open()
    await fix(page, [12.75135, 80.2010], 5)
    await walk()
    await page.clock.fastForward(300000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForFunction(() => window.__watchers.length === 2)
    await page.locator('.nav-exit-btn').click()
    await walk()
    assert.deepEqual((await mapView(page)).start, [12.75137, 80.204085], 'Reused stale GPS after resume')
    await fix(page, [12.75135, 80.2010], 5)
    await page.clock.runFor(500)
    assert.deepEqual((await mapView(page)).start, [12.75135, 80.2010])
  })
  await check('F05', async ({ page, open, walk }) => {
    await open()
    await fix(page, [12.75135, 80.2010], 5)
    await walk()
    await page.evaluate(() => {
      window.resumeCount = 0
      navigator.geolocation.watchPosition = (success, failure) => {
        window.deny = () => failure({ code: 1, message: 'denied' })
        return ++window.resumeCount
      }
    })
    await page.clock.fastForward(22000)
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.deny()
    })
    await page.clock.runFor(500)
    assert.equal(await page.locator('.nav-gps-retry').count(), 1, 'Missing permission recovery on resume')
    await page.locator('.nav-gps-retry').click()
    assert.equal(await page.evaluate(() => window.resumeCount), 2)
  })
  await check('F06', async ({ page }) => {
    const catalog = await (await fetch(fixture.origin + '/data/locations.json')).json()
    await page.route('**/api/admin/events', r => r.fulfill({ json: [] }))
    for (const role of ['superadmin', 'festadmin']) {
      await page.route('**/api/admin/login', r => r.fulfill({ json: { role, username: 'local', access_token: 'synthetic' } }))
      await page.goto(fixture.origin + '/admin')
      await page.getByLabel('Username').fill('local')
      await page.getByLabel('Access key').fill('k'.repeat(43))
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.getByRole('button', { name: role === 'superadmin' ? 'Add Event' : '+ Add Fest Schedule' }).click()
      const venue = page.locator('select').filter({ has: page.locator('option[value="cse-block"]') })
      await venue.waitFor()
      const options = await venue.evaluate(e => Array.from(e.options, o => [o.value, o.label]))
      assert.deepEqual(options.map(o => o[0]).sort(), catalog.map(l => l.id).sort(), role + ' venue drift')
      const labels = new Map(options)
      assert.notEqual(labels.get('sports-complex'), labels.get('sports-complex-main'))
      await page.getByRole('button', { name: 'Sign out' }).click()
      await page.unroute('**/api/admin/login')
    }
  })
  await check('F07', async ({ page }) => {
    await page.route('**/api/admin/login', r => r.fulfill({ json: { role: 'superadmin', username: 'local', access_token: 'synthetic' } }))
    await page.route('**/api/admin/events', r => r.fulfill({ json: [] }))
    await page.route('**/api/road-segments', r => r.fulfill({ status: 503, json: { detail: 'Unavailable' } }))
    await page.goto(fixture.origin + '/admin')
    const failure = page.waitForResponse(r => r.url().endsWith('/road-segments'))
    await page.getByLabel('Username').fill('local')
    await page.getByLabel('Access key').fill('k'.repeat(43))
    await page.getByRole('button', { name: 'Sign in' }).click()
    await failure
    await page.getByRole('button', { name: 'Road Closures' }).click()
    await page.unroute('**/api/road-segments')
    await page.getByRole('button', { name: 'Retry road status' }).click()
    await page.getByText(/Main Road Spine/).first().waitFor()
  })
  await check('F08', async ({ page, open, walk }) => {
    await open()
    await fix(page, [12.75135, 80.2010], 120)
    await page.clock.runFor(8000)
    assert.doesNotMatch(await page.locator('.status-pill.gps').innerText(), /Waiting/)
    await open()
    await fix(page, [12.75135, 80.2010], 300)
    await page.clock.runFor(8000)
    await walk()
    assert.deepEqual((await mapView(page)).start, [12.75137, 80.204085])
    await fix(page, [12.75135, 80.2010], 10)
    // Flush the React commit and Leaflet's next paint before reading the drawn line.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.clock.runFor(500)
    assert.deepEqual((await mapView(page)).start, [12.75135, 80.2010])
  })
  await check('F09', async ({ page }) => {
    await page.goto(fixture.origin + '/event/budget-fixture-event')
    await page.getByRole('button', { name: 'Get Directions' }).click()
    const stats = page.locator('.event-route-stat-value')
    await stats.first().waitFor()
    assert.equal(await stats.last().innerText(), 'Main Gate')
    const original = await stats.first().innerText()
    await fix(page, [12.75135, 80.2010], 5)
    await page.clock.runFor(1000)
    assert.equal(await stats.last().innerText(), 'Your location')
    assert.notEqual(await stats.first().innerText(), original)
    await page.getByRole('button', { name: 'Start Navigation' }).click()
    await page.locator('.nav-exit-btn').waitFor()
    assert.deepEqual((await mapView(page)).start, [12.75135, 80.2010])
  })
  await check('F10', async ({ page, open }) => {
    await open()
    const storage = 'ssn_campus_static_snapshot_refresh_v1'
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.savedAt, storage)
    const state = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage)
    const before = await state()
    publish(null, 'Duplicate sequence', sequence)
    const version = page.waitForResponse(r => r.url().endsWith('/data/version.json'))
    await page.clock.fastForward(150000)
    await version
    await page.clock.runFor(1000)
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.failures > 0, storage)
    assert.equal((await state()).failures, 1, 'A conflicting release was treated as a successful check')
    assert.equal((await state()).savedAt, before.savedAt)
    await page.locator('.offline-indicator[aria-label*="Version conflict"]').waitFor()
    publish(null, 'Corrected release')
    const updated = page.waitForResponse(r => r.url().includes('/data/snapshot.'))
    await page.clock.fastForward(370000)
    await updated
    await page.clock.runFor(1000)
    // A response precedes the asynchronous hash check and durable cache write.
    await page.waitForFunction(([key, old]) => JSON.parse(localStorage.getItem(key))?.savedAt > old,
      [storage, before.savedAt])
    assert.equal((await state()).failures, 0)
    assert.ok((await state()).savedAt > before.savedAt)
    await page.locator('.offline-indicator[aria-label*="Version conflict"]').waitFor({ state: 'hidden' })
  })
  await check('F12', async ({ page, open, input }) => {
    await open()
    await input.fill('block')
    const first = page.locator('.search-suggestions button').first()
    await first.waitFor()
    await input.press('Tab')
    await page.keyboard.press('Tab')
    await page.clock.runFor(500)
    assert.equal(await page.evaluate(() => document.activeElement.closest('.search-suggestions') !== null), true, 'Keyboard lost the focused suggestion')
    await page.keyboard.press('Escape')
    await first.waitFor({ state: 'hidden' })
    await input.focus()
    await first.waitFor()
    await input.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await first.waitFor({ state: 'hidden' })
  })
  await check('F13', async ({ page, open, walk }) => {
    await open()
    const pins = page.locator('.leaflet-marker-icon:not(.user-marker-icon)')
    await pins.first().waitFor()
    const catalog = await (await fetch(fixture.origin + '/data/locations.json')).json()
    assert.equal(await pins.count(), catalog.length)
    const faults = await pins.evaluateAll(nodes => nodes.filter(n => !n.title || n.offsetWidth < 44 || n.offsetHeight < 44).length)
    assert.equal(faults, 0, 'Unnamed or undersized map pins')
    // Exercise the pointer path at the overlapping Civil and EEE markers,
    // including when they lie outside the initial viewport.
    await page.locator('.leaflet-marker-icon[title*="Civil"]').evaluate(pin => {
      const bounds = pin.getBoundingClientRect()
      pin.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1,
        clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 }))
    })
    const choices = page.locator('.place-pin-choices button')
    await choices.filter({ hasText: /Civil/ }).waitFor()
    await choices.filter({ hasText: /EEE/ }).waitFor()
    await choices.filter({ hasText: /EEE/ }).evaluate(button => button.click())
    await choices.first().waitFor({ state: 'detached' })
    await walk()
    for (const selector of ['.leaflet-control-zoom-in', '.leaflet-control-zoom-out', '.leaflet-control-rotate-toggle', '.nav-sheet-grip']) {
      const size = await page.locator(selector).first().evaluate(el => Math.min(el.offsetHeight, el.offsetWidth))
      assert.ok(size >= 44, selector + ' target size ' + size)
    }
  })
} finally {
  await browser.close()
  await fixture.close()
}
