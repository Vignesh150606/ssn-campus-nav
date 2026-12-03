// A phone lying still indoors may report one rough position and nothing more.
// After the short waiting window that position must still be used for routes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'
import { controlGps, startTracking, fix, mapView, near } from './fixtures/phoneGps.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const HERE = [12.75135, 80.2010]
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
  assert.deepEqual(errors, [])
  console.log('First fix: a single rough position starts the trip once the waiting window closes')
} finally {
  await browser?.close()
  await fixture.close()
}
