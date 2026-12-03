import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'uiOverlays', record: () => {}, onError: error => errors.push(error) })
let browser

async function openPhone({ installPrompt, denyLocation }) {
  const context = await browser.newContext({
    ...devices['iPhone SE'],
    viewport: { width: 375, height: 812 },
    reducedMotion: 'reduce',
  })
  await context.addInitScript(denied => {
    if (denied) {
      const reject = (_resolve, fail) => queueMicrotask(() => fail({ code: 1, message: 'User denied Geolocation' }))
      navigator.geolocation.getCurrentPosition = reject
      navigator.geolocation.watchPosition = (...args) => { reject(...args); return 1 }
    }
  }, denyLocation)
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(fixture.origin)
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  if (installPrompt) {
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true })
      event.prompt = async () => {}
      event.userChoice = Promise.resolve({ outcome: 'dismissed' })
      window.dispatchEvent(event)
    })
    await page.getByRole('complementary', { name: 'Install Campus Navigator' }).waitFor()
  }
  if (denyLocation) await page.getByText('Location access is off').waitFor()
  return { context, page }
}

async function assertControlsClear(page, denyLocation) {
  await page.waitForFunction(() => {
    const sheet = document.querySelector('.results-sheet.tier-full')
    const overlay = document.querySelector('.search-overlay')
    return sheet && sheet.getBoundingClientRect().top >= overlay.getBoundingClientRect().bottom + 6
  })
  const chip = page.locator('.chip-row button').first()
  await chip.click({ trial: true })
  if (denyLocation) await page.getByRole('button', { name: 'Retry', exact: true }).click({ trial: true })
}

try {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
    args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
  })
  for (const [installPrompt, denyLocation] of [[true, false], [false, true], [true, true]]) {
    const { page, context } = await openPhone({ installPrompt, denyLocation })
    const find = page.getByRole('button', { name: 'Resize campus places sheet' })
    await find.click()
    await assertControlsClear(page, denyLocation)
    await context.close()
  }

  const { page, context } = await openPhone({ installPrompt: false, denyLocation: true })
  const banner = page.getByRole('complementary', { name: 'Install Campus Navigator' })
  assert.equal(await banner.count(), 0, 'Install banner needs a native browser prompt')
  const darkToggle = page.getByRole('button', { name: 'Switch to dark theme', exact: true })
  const lightToggle = page.getByRole('button', { name: 'Switch to light theme', exact: true })
  await darkToggle.click()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await lightToggle.click()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  await page.getByRole('button', { name: 'Install app', exact: true }).click()
  await page.getByRole('dialog').getByText('Add to Home Screen', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Keep browsing' }).click()
  assert.equal(await page.evaluate(() => localStorage.getItem('ssn_install_prompt_v1')), null)
  await page.getByRole('textbox', { name: 'Search campus' }).fill('Main Auditorium')
  await page.locator('.location-card').filter({ hasText: 'Main Auditorium' }).first().getByRole('button', { name: 'Directions' }).click()
  await page.getByRole('button', { name: 'Start Navigation', exact: true }).first().waitFor()
  assert.equal(await page.getByText(/User denied Geolocation/).count(), 0)
  await page.waitForFunction(() => {
    const line = document.querySelector('path.route-preview-dash')
    const overlay = document.querySelector('.search-overlay')
    const map = document.querySelector('.leaflet-container')
    if (!line || !overlay || !map) return false
    const route = line.getBoundingClientRect()
    return route.height > 0 && route.top > overlay.getBoundingClientRect().bottom &&
      route.bottom < map.getBoundingClientRect().bottom
  }, undefined, { timeout: 6_000 }).catch(async error => {
    const boxes = await page.evaluate(() => Object.fromEntries(
      ['.results-sheet', '.search-overlay', '.leaflet-container', 'path.route-preview-dash', '.map-layer'].map(selector =>
        [selector, document.querySelector(selector)?.getBoundingClientRect().toJSON()]),
    ))
    throw new Error('The route is not in the usable map area: ' + JSON.stringify(boxes), { cause: error })
  })
  await context.close()
  assert.deepEqual(errors, [])
  console.log('PASS: expanded sheets leave search and retry controls clickable, denied GPS previews fit below notices, manual install help stays available.')
} finally {
  await browser?.close()
  await fixture.close()
}
