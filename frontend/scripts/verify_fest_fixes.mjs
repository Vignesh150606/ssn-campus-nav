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
} finally {
  await browser.close()
  await fixture.close()
}
