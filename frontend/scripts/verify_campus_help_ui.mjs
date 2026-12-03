import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer, eventName } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const fixture = await startBudgetServer({ phase: () => 'campusHelpUI', record: () => {}, onError: error => { throw error } })
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
const failures = []

async function check(name, test, withLocation = false) {
  const context = await browser.newContext({
    ...devices['iPhone SE'], viewport: { width: 360, height: 520 }, reducedMotion: 'reduce',
    ...(withLocation ? { permissions: ['geolocation'], geolocation: { latitude: 12.75137, longitude: 80.204085, accuracy: 5 } } : {}),
  })
  try {
    if (!withLocation) await context.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (_success, fail) => queueMicrotask(() => fail({ code: 1 }))
      navigator.geolocation.watchPosition = (...args) => { navigator.geolocation.getCurrentPosition(...args); return 1 }
    })
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    await test(page)
    console.log('PASS: ' + name)
  } catch (error) {
    failures.push(new Error(name, { cause: error }))
    console.error('FAIL: ' + name + ' — ' + error.message)
  } finally {
    await context.close()
  }
}

async function ask(page, question) {
  await page.getByRole('textbox', { name: 'Ask a campus question' }).fill(question)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const turn = page.locator('.campus-help-turn').last()
  await turn.getByText(question, { exact: true }).waitFor()
  return turn
}

try {
  await check('19 · Where is the library? → View on map', async page => {
    await page.goto(fixture.origin + '/help')
    const turn = await ask(page, 'Where is the library?')
    await turn.getByRole('link', { name: /View on map for Central Library/ }).click()
    await page.getByText('Location access is off').waitFor()
    const label = page.getByRole('tooltip').filter({ hasText: 'Central Library (CS Block)' })
    await label.waitFor()
    await page.waitForFunction(() => {
      const pin = document.querySelector('.leaflet-marker-icon[title="Central Library (CS Block)"]')?.getBoundingClientRect()
      const label = document.querySelector('.leaflet-tooltip')?.getBoundingClientRect()
      const overlay = document.querySelector('.search-overlay')?.getBoundingClientRect()
      const sheet = document.querySelector('.results-sheet')?.getBoundingClientRect()
      return pin && label && overlay && sheet && pin.top >= overlay.bottom && Math.max(pin.bottom, label.bottom) < sheet.top
    }, undefined, { timeout: 5000 })
  })
  await check('20 · Where is the library? → chat Back then browser Back', async page => {
    // Give the browser a distinct previous entry to check after returning to the map.
    await page.goto(fixture.origin + '/help?earlier=1')
    await page.goto(fixture.origin)
    await page.getByRole('link', { name: 'Ask Campus', exact: true }).click()
    await ask(page, 'Where is the library?')
    const entry = await page.evaluate(() => window.history.state?.idx)
    await page.getByRole('link', { name: 'Back to map' }).click()
    await page.waitForURL(fixture.origin + '/')
    assert.equal(await page.evaluate(() => window.history.state?.idx), entry - 1, 'The chat arrow should pop its own history entry')
    await page.goBack()
    assert.doesNotMatch(page.url(), /\/help(?:$|\?[^e])/)
  })
  await check('23 · Food → start of a long reply stays visible', async page => {
    await page.goto(fixture.origin)
    await page.getByRole('link', { name: 'Ask Campus', exact: true }).click()
    const turn = await ask(page, 'food')
    await turn.getByText(/Food places/).waitFor()
    const question = await turn.locator('.campus-help-question').boundingBox()
    const answer = await turn.locator('.campus-help-answer').boundingBox()
    const log = await page.getByRole('log').boundingBox()
    assert.ok(question.y >= log.y - 1 && answer.y < log.y + log.height, 'The question and top of the newest answer must be in view')
  }, true)
  await check('25 · Where is the library? → whole-minute walking estimate', async page => {
    await page.goto(fixture.origin + '/help')
    const turn = await ask(page, 'Where is the library?')
    await turn.getByText(/about \d+ min walk/).waitFor()
  })
  await check('29 · Report a problem → no empty-form entry', async page => {
    await page.goto(fixture.origin + '/help')
    await page.getByRole('heading', { name: 'Ask Campus' }).waitFor()
    const topics = page.locator('.campus-help-topics')
    assert.equal(await topics.getByRole('button', { name: 'Report a problem' }).count(), 0, 'Hide the report tile until a form is configured')
    const turn = await ask(page, 'Report a problem')
    await turn.getByText('The report form is not available yet.').waitFor()
  })
  await check('30 · When is the fixture event? → status updates in saved chat', async page => {
    const date = new Date().toISOString().slice(0, 10)
    await page.clock.install({ time: new Date(date + 'T12:00:00+05:30') })
    await page.goto(fixture.origin + '/help')
    const turn = await ask(page, 'When is ' + eventName + '?')
    await turn.locator('[data-status="Now"]').waitFor()
    await page.clock.fastForward(6 * 60 * 60 * 1000)
    await turn.locator('[data-status="Ended"]').waitFor()
    await page.reload()
    await turn.locator('[data-status="Ended"]').waitFor()
  })
} finally {
  await browser.close()
  await fixture.close()
}
assert.equal(failures.length, 0, 'Campus Help interaction regressions')
