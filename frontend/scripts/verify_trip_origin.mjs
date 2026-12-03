// Where a trip begins when Start is actually tapped: from the visitor when they
// are close enough to a walkway, otherwise from the Main Gate. Never blocked.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer, eventId } from './fixtures/networkBudgetServer.mjs'
import { controlGps, startTracking, fix, mapView, near } from './fixtures/phoneGps.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const GATE = [12.75137, 80.204085]
const ROAD_OUTSIDE_GATE = [12.75137, 80.2075] // just past the east edge of the campus tiles
const ON_CAMPUS = [12.75135, 80.2010]
const FAR_AWAY = [
  ['another part of the city', [13.0418, 80.2341]],
  ['just north of the destination', [12.7600, 80.19728]],
]

const errors = []
const fixture = await startBudgetServer({ phase: () => 'tripOrigin', record: () => {}, onError: error => errors.push(error) })
let browser

async function openPhone() {
  const context = await browser.newContext({
    ...devices['Pixel 5'], viewport: { width: 390, height: 760 },
    permissions: ['geolocation'], serviceWorkers: 'block', reducedMotion: 'reduce',
  })
  await controlGps(context)
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install()
  await page.goto(fixture.origin)
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  await startTracking(page)
  return { context, page }
}

async function previewCse(page) {
  await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
  await page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
  await page.locator('.preview-collapsed-start-btn:not([disabled])').waitFor()
}

async function tapStart(page) {
  await page.getByRole('button', { name: 'Start Navigation', exact: true }).click()
  await page.getByRole('button', { name: 'Exit navigation' }).waitFor()
  await page.clock.runFor(2000)
}

async function expectStart(page, point, message) {
  const view = await mapView(page)
  assert.ok(near(view.start, point), `${message}: route starts at ${view.start}, expected ${point}`)
}

// Walks a few metres per fix, spaced past the reroute cooldown.
async function walk(page, [lat, lng], count) {
  for (let step = 0; step < count; step++) {
    await fix(page, [lat + step * 0.00002, lng])
    await page.clock.runFor(8000)
  }
}

try {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
    args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
  })

  {
    const { context, page } = await openPhone()
    await fix(page, ROAD_OUTSIDE_GATE)
    await previewCse(page)
    assert.equal(await page.getByText('From Main Gate').count(), 0, 'the road outside the gate is close enough to start from')
    await tapStart(page)
    await expectStart(page, ROAD_OUTSIDE_GATE, 'start outside the gate')
    await walk(page, ROAD_OUTSIDE_GATE, 4)
    await expectStart(page, ROAD_OUTSIDE_GATE, 'walking outside the gate')
    assert.equal(await page.locator('.user-marker-icon').count(), 1, 'the visitor stays marked')
    const before = (await mapView(page)).center
    await page.clock.runFor(4000)
    assert.ok(near((await mapView(page)).center, before), 'the map settles when the visitor is past the tile edge')
    await context.close()
  }

  for (const [name, spot] of FAR_AWAY) {
    const { context, page } = await openPhone()
    await fix(page, spot)
    await previewCse(page)
    await page.getByText('From Main Gate', { exact: true }).waitFor()
    await page.getByText('You are away from campus', { exact: true }).waitFor()
    await tapStart(page)
    await expectStart(page, GATE, `${name}: start`)
    const remaining = await page.locator('.nav-bottom-row-collapsed').innerText()
    await walk(page, spot, 6)
    await expectStart(page, GATE, `${name}: the live rerouter must keep the Main Gate route`)
    assert.equal(await page.locator('.nav-bottom-row-collapsed').innerText(), remaining, `${name}: a far point is not progress`)
    assert.equal(await page.locator('.arrival-btn').count(), 0, `${name}: a far point is not arrival`)
    await fix(page, ON_CAMPUS)
    await page.clock.runFor(3000)
    await expectStart(page, ON_CAMPUS, `${name}: reaching campus`)
    await context.close()
  }

  for (const [spot, origin, latestFix, expectedStart] of [
    [FAR_AWAY[0][1], 'Main Gate', FAR_AWAY[0][1], GATE],
    [ON_CAMPUS, 'Your location', ON_CAMPUS, ON_CAMPUS],
    [FAR_AWAY[0][1], 'Main Gate', ON_CAMPUS, ON_CAMPUS],
    [ON_CAMPUS, 'Your location', FAR_AWAY[0][1], GATE],
  ]) {
    const { context, page } = await openPhone()
    await fix(page, spot)
    await page.evaluate(path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')) }, '/event/' + eventId)
    await page.getByRole('button', { name: /Get Directions/ }).click()
    const stat = page.locator('.event-route-stat').filter({ hasText: 'Starting from' })
    await stat.waitFor()
    assert.ok((await stat.innerText()).includes(origin), `event directions should start from ${origin}`)
    await fix(page, latestFix)
    await page.getByRole('button', { name: /Start Navigation/ }).click()
    await page.getByRole('button', { name: 'Exit navigation' }).waitFor()
    await expectStart(page, expectedStart, `event preview from ${origin}: Start must use the latest fix`)
    await context.close()
  }

  assert.deepEqual(errors, [])
  console.log('Trip origin: Start is never blocked; nearby trips start at the visitor, far ones at the Main Gate')
} finally {
  await browser?.close()
  await fixture.close()
}
