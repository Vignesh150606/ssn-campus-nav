// A phone lying still indoors may report one rough position and nothing more.
// After the short waiting window that position must still be used for routes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'
import { controlGps, startTracking, fix, mapView, near } from './fixtures/phoneGps.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const HERE = [12.75135, 80.2010]
const GATE = [12.75137, 80.204085]

// Points about 10 m apart along the drawn route.
const stepsAlong = path => path.slice(1).flatMap((end, index) => {
  const start = path[index]
  const count = Math.max(1, Math.ceil(Math.hypot(end.lat - start.lat, end.lng - start.lng) / 0.0001))
  return Array.from({ length: count }, (_, step) => [
    start.lat + (end.lat - start.lat) * (step + 1) / count,
    start.lng + (end.lng - start.lng) * (step + 1) / count,
  ])
})
const errors = []
const fixture = await startBudgetServer({ phase: () => 'firstFix', record: () => {}, onError: error => errors.push(error) })
let browser

try {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
    args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
  })
  const context = await browser.newContext({ ...devices['Pixel 5'], permissions: ['geolocation'], serviceWorkers: 'block' })
  await controlGps(context)
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install()
  await page.goto(fixture.origin)
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  await startTracking(page)

  await fix(page, HERE, 120)
  await page.clock.runFor(8000)

  await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
  await page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
  const start = page.locator('.preview-collapsed-start-btn:not([disabled])')
  await start.waitFor()
  assert.equal(await page.locator('.preview-mode').getByText('From Main Gate').count(), 0,
    'route preview ignored the only position the phone reported')
  await start.click()
  await page.getByRole('button', { name: 'Exit navigation' }).waitFor()
  await page.clock.runFor(2000)
  const view = await mapView(page)
  assert.ok(near(view.start, HERE), `trip starts at ${view.start}, expected the reported position`)
  // A phone that never does better than 50 m must still navigate once the
  // waiting window closes. Fixes worse than 150 m stay out of route logic.
  for (const [accuracy, navigates] of [[60, true], [100, true], [300, false]]) {
    const rough = await browser.newContext({ ...devices['Pixel 5'], permissions: ['geolocation'], serviceWorkers: 'block', reducedMotion: 'reduce' })
    await controlGps(rough)
    const walker = await rough.newPage()
    walker.on('pageerror', error => errors.push(error.message))
    await walker.clock.install()
    await walker.goto(fixture.origin)
    await walker.getByRole('textbox', { name: 'Search campus' }).waitFor()
    await startTracking(walker)
    await fix(walker, GATE, accuracy)
    await walker.clock.runFor(7000)
    await walker.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
    await walker.clock.runFor(1000)
    await walker.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
    await walker.locator('.preview-collapsed-start-btn:not([disabled])').click()
    await walker.getByRole('button', { name: 'Exit navigation' }).waitFor()
    await walker.clock.runFor(2000)
    const remaining = walker.locator('.nav-bottom-row-collapsed')
    const before = await remaining.innerText()
    const steps = stepsAlong((await mapView(walker)).path)
    for (const point of steps.slice(0, Math.floor(steps.length / 2))) {
      await fix(walker, point, accuracy)
      await walker.clock.runFor(1000)
    }
    const halfway = await remaining.innerText()
    assert.equal(halfway !== before, navigates, `${accuracy} m: remaining distance went from "${before}" to "${halfway}"`)
    for (const point of [...steps.slice(Math.floor(steps.length / 2)), steps.at(-1), steps.at(-1)]) {
      await fix(walker, point, accuracy)
      await walker.clock.runFor(1000)
    }
    assert.equal(await walker.locator('.arrival-card').count(), navigates ? 1 : 0, `${accuracy} m: arrival card at the destination`)
    await rough.close()
  }
  assert.deepEqual(errors, [])
  console.log('First fix: a single rough position starts the trip once the waiting window closes, and rough walks still navigate')
} finally {
  await browser?.close()
  await fixture.close()
}
