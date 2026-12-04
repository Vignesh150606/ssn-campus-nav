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
  const linkTest = await openPhone({ installPrompt: false, denyLocation: true })
  await linkTest.page.clock.install()
  await linkTest.page.getByRole('link', { name: 'Fest Schedule' }).click()
  await linkTest.page.getByRole('heading', { name: 'Fest Schedule' }).waitFor()
  await linkTest.page.evaluate(() => {
    history.pushState({ ...history.state, idx: history.state.idx + 1 }, '', '/location/invalid-place')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await linkTest.page.getByText(/Location not found/).waitFor()
  await linkTest.page.goBack()
  await linkTest.page.getByRole('heading', { name: 'Fest Schedule' }).waitFor()
  await linkTest.page.clock.fastForward(2500)
  assert.equal(new URL(linkTest.page.url()).pathname, '/events', 'Leaving a missing place link cancels its redirect')
  await linkTest.context.close()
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
    const map = document.querySelector('.leaflet-container')
    if (!line || !map || document.querySelector('.search-overlay')) return false
    const route = line.getBoundingClientRect()
    const viewport = map.getBoundingClientRect()
    return viewport.top < 2 && viewport.height >= innerHeight * 0.76 && route.height > 0 &&
      route.top > viewport.top && route.bottom < viewport.bottom
  }, undefined, { timeout: 6_000 }).catch(async error => {
    const boxes = await page.evaluate(() => Object.fromEntries(
      ['.results-sheet', '.leaflet-container', 'path.route-preview-dash', '.map-layer'].map(selector =>
        [selector, document.querySelector(selector)?.getBoundingClientRect().toJSON()]),
    ))
    throw new Error('The route is not in the usable map area: ' + JSON.stringify(boxes), { cause: error })
  })
  await page.getByRole('button', { name: 'Retry', exact: true }).click({ trial: true })
  await page.getByRole('button', { name: 'Show route details' }).click()
  await page.getByRole('button', { name: 'Back to map' }).click()
  await page.getByRole('button', { name: 'Close route preview' }).click()
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  await context.close()

  const offCampus = await browser.newContext({
    ...devices['iPhone SE'],
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    permissions: ['geolocation'],
    geolocation: { latitude: 12.97, longitude: 77.59, accuracy: 4 },
    reducedMotion: 'reduce',
  })
  const remote = await offCampus.newPage()
  await remote.goto(fixture.origin)
  await remote.getByText(/GPS ±4m/).waitFor()
  await remote.getByRole('textbox', { name: 'Search campus' }).fill('Civil Block')
  await remote.locator('.location-card').filter({ hasText: 'Civil Block' }).first().getByRole('button', { name: 'Directions' }).click()
  await remote.getByText('From Main Gate', { exact: true }).waitFor()
  const summary = await remote.locator('.preview-trip-summary').textContent()
  assert.match(summary, /^\d{1,2} min walk · (?:\d{1,3} m|[12]\.\d km)/)
  // Owner requirement: being away from campus explains the Main Gate origin
  // but never blocks Start (see verify_trip_origin.mjs for what Start does).
  await remote.getByText('You are away from campus', { exact: true }).waitFor()
  assert.equal(await remote.getByRole('button', { name: 'Start Navigation', exact: true }).isEnabled(), true)
  await offCampus.setGeolocation({ latitude: 12.75137, longitude: 80.204085, accuracy: 4 })
  await remote.getByText('From Main Gate', { exact: true }).waitFor({ state: 'hidden' })
  await remote.getByText('You are away from campus', { exact: true }).waitFor({ state: 'hidden' })
  await remote.getByRole('button', { name: 'Start Navigation', exact: true }).click()
  await remote.getByRole('button', { name: 'Exit navigation' }).click()
  await remote.getByRole('textbox', { name: 'Search campus' }).waitFor()
  await offCampus.close()

  const tablet = await browser.newContext({
    viewport: { width: 768, height: 1024 },
    colorScheme: 'dark',
    permissions: ['geolocation'],
    geolocation: { latitude: 12.75137, longitude: 80.204085, accuracy: 4 },
    reducedMotion: 'reduce',
  })
  const wide = await tablet.newPage()
  await wide.goto(fixture.origin)
  await wide.getByText(/GPS ±4m/).waitFor()
  await wide.getByRole('textbox', { name: 'Search campus' }).fill('Civil Block')
  await wide.locator('.location-card').filter({ hasText: 'Civil Block' }).first().getByRole('button', { name: 'Directions' }).click()
  await wide.getByRole('button', { name: 'Start Navigation', exact: true }).waitFor()
  await wide.waitForFunction(() => {
    if (document.querySelector('.leaflet-pan-anim')) return false
    const path = document.querySelector('path.route-preview-dash')?.getBoundingClientRect()
    const map = document.querySelector('.leaflet-container')?.getBoundingClientRect()
    return path && map && path.left > map.left && path.right < map.right
  }, undefined, { timeout: 6_000 })
  await tablet.close()
  assert.deepEqual(errors, [])
  console.log('PASS: browse overlays, compact route preview and retry, tablet route framing, outside-campus gate preview, on-campus navigation and exit.')
} finally {
  await browser?.close()
  await fixture.close()
}
