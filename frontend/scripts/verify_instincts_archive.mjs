import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, readdir } from 'node:fs/promises'
import { startBudgetServer, eventName } from './fixtures/networkBudgetServer.mjs'

const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
const entries = await readJson('../src/data/instincts26.json')
const venues = new Set((await readJson('../public/data/locations.json')).map(place => place.id))
assert.equal(entries.length, 50)
assert.equal(new Set(entries.map(event => event.id)).size, 50, 'Each scheduled slot must have its own event ID')
assert.deepEqual(Object.entries(Object.groupBy(entries, event => event.date)).map(([date, day]) => [date, day.length]), [
  ['2026-03-12', 15], ['2026-03-13', 22], ['2026-03-14', 13],
])
assert.deepEqual(entries.filter(event => !event.end_time).map(event => [event.name, event.start_time]), [
  ['Choreonite', '18:30'], ['Pro-Show', '18:30'], ['DJ Night', '18:30'],
])
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/
for (const event of entries) {
  assert.ok(event.description && event.venue, event.id + ' needs a description and venue')
  assert.ok(time.test(event.start_time) && (!event.end_time || (time.test(event.end_time) && event.start_time < event.end_time)), event.id + ' has invalid hours')
  assert.ok(venues.has(event.location_id), event.id + ' is missing a valid map pin')
  if (event.venue === 'Central Seminar Hall') {
    assert.equal(event.location_id, 'ece-block')
    assert.ok(!event.room_number && !event.floor)
  }
  if (event.venue === 'Front of Fountain') assert.equal(event.location_id, 'ssn-fountain')
}

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const workerRequests = []
const fixtureErrors = []
const fixture = await startBudgetServer({
  phase: () => 'instinctsArchive',
  record: (request, type) => { if (type === 'worker') workerRequests.push(request.path) },
  onError: error => fixtureErrors.push(error),
})
let browser
const failures = []
async function check(name, run) {
  try { await run(); console.log('PASS: ' + name) }
  catch (error) { failures.push(new Error(name, { cause: error })); console.error('FAIL: ' + name + ' — ' + error.message) }
}

await check('archive is absent from the initial navigation bundles', async () => {
  const assets = new URL('../.cloudflare/output/v1/workers/default/assets/', import.meta.url)
  const html = await readFile(new URL('index.html', assets), 'utf8')
  const initial = [...html.matchAll(/(?:src|href)="(\/assets\/[^"\s]+\.js)"/g)].map(match => match[1])
  assert.ok(initial.length, 'Expected the built entry and its static preloads')
  for (const file of initial) {
    const bytes = await readFile(new URL(file.slice(1), assets), 'utf8')
    assert.ok(!bytes.includes('instincts-26-day-1-inauguration'), `${file} includes the archive on first load`)
  }
  const chunks = (await readdir(new URL('assets/', assets))).filter(file => file.endsWith('.js'))
  const archiveChunks = (await Promise.all(chunks.map(async file => (
    (await readFile(new URL('assets/' + file, assets), 'utf8')).includes('instincts-26-day-1-inauguration') ? file : null
  )))).filter(Boolean)
  assert.equal(archiveChunks.length, 1, 'Expected one shared static archive chunk')
})

await check('archive regression is registered in package.json and AGENTS.md', async () => {
  const { scripts } = await readJson('../package.json')
  assert.equal(scripts['test:instincts-archive'], 'node scripts/verify_instincts_archive.mjs')
  const docs = await readFile(new URL('../../AGENTS.md', import.meta.url), 'utf8')
  assert.match(docs, /npm\.cmd run test:instincts-archive/)
})

try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
  // The fixture's Sports Complex Road closure isolates SNU. Check the refusal,
  // then publish the reopening before exercising the complete trip below.
  const blocked = await browser.newPage({ ...devices['iPhone SE'] })
  try {
    await blocked.goto(fixture.origin + '/event/instincts-26-day-1-lights-camera-sale')
    await blocked.waitForFunction(() => JSON.parse(localStorage.getItem('ssn_campus_static_snapshot_refresh_v1'))?.savedAt)
    await blocked.getByRole('button', { name: /Get Directions/ }).click()
    await blocked.getByText(/No open route found.*Sports Complex Road/).waitFor()
    assert.equal(await blocked.getByRole('button', { name: /Start Navigation/ }).count(), 0)
  } finally { await blocked.close() }
  await fixture.reopenRoad()
  const context = await browser.newContext({ ...devices['iPhone SE'], colorScheme: 'dark' })
  await context.addInitScript(() => {
    navigator.geolocation.watchPosition = (_success, fail) => {
      queueMicrotask(() => fail({ code: 1, message: 'User denied Geolocation' }))
      return 1
    }
  })
  const external = []
  context.on('request', request => {
    const url = new URL(request.url())
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== fixture.origin) external.push(url.origin)
  })
  const page = await context.newPage()
  await page.goto(fixture.origin + '/events')
  const archive = page.getByRole('region', { name: 'Instincts ’26 Archive' })
  await archive.getByRole('link', { name: /Inauguration/ }).waitFor()
  assert.deepEqual(await archive.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))), entries.map(event => `/event/${event.id}`))
  await page.getByRole('region', { name: 'Published events' }).getByRole('link', { name: new RegExp(eventName) }).waitFor()

  await check('Back restores the schedule scroll', async () => {
    const djNight = archive.getByRole('link', { name: /DJ Night/ })
    const scroll = page.locator('.schedule-scroll-container')
    await djNight.scrollIntoViewIfNeeded()
    const at = await scroll.evaluate(el => el.scrollTop)
    assert.ok(at > 1000, 'Expected DJ Night well below the fold')
    await djNight.click()
    await page.getByRole('heading', { name: 'DJ Night' }).waitFor()
    await page.goBack()
    await djNight.waitFor()
    const back = await scroll.evaluate(el => el.scrollTop)
    assert.ok(Math.abs(back - at) <= 2, `Expected scroll ${at} after Back, got ${back}`)
  })
  await check('event details use the schedule date and clock format', async () => {
    const datePage = await context.newPage()
    try {
      await datePage.goto(fixture.origin + '/event/instincts-26-day-3-dj-night')
      await datePage.getByRole('heading', { name: 'DJ Night' }).waitFor()
      const subtitle = await datePage.locator('.event-banner-meta-row').innerText()
      assert.match(subtitle, /14 Mar 2026/)
      assert.match(subtitle, /6:30 PM IST/)
    } finally { await datePage.close() }
  })

  const detail = await context.newPage()
  await detail.goto(fixture.origin + '/event/instincts-26-day-1-lights-camera-sale')
  await detail.getByRole('heading', { name: 'Lights! Camera! Sale!' }).waitFor()
  await detail.getByText('SNU AB1 Seminar Hall', { exact: true }).waitFor()
  await detail.getByText('Directions end at the SNU Academic Block map pin.', { exact: true }).waitFor()
  assert.equal(await detail.getByRole('link', { name: /Official Instincts/ }).getAttribute('href'), 'https://www.ssnsnucinstincts.com/schedule')
  await detail.getByRole('button', { name: /Get Directions/ }).click()
  await detail.getByRole('button', { name: /Start Navigation/ }).click()
  await detail.locator('.nav-bottom-sheet').waitFor({ timeout: 5000 }).catch(async error => {
    throw new Error('Event navigation did not open: ' + JSON.stringify(await detail.evaluate(() => ({
      path: location.pathname, event: history.state?.usr?.eventInfo?.name,
      permissionBanner: Boolean(document.querySelector('.location-permission-banner')),
      activeNavigation: Boolean(document.querySelector('.home.nav-mode')),
    }))), { cause: error })
  })
  await check('denied GPS has a Retry action and returning from Schedule keeps the trip', async () => {
    const notice = detail.locator('.nav-gps-pill')
    await notice.getByText('Location access is off', { exact: true }).waitFor({ timeout: 2000 })
    await notice.getByRole('button', { name: 'Retry' }).click()
    await notice.getByText('Location access is off', { exact: true }).waitFor()
    await detail.getByRole('link', { name: 'Fest Schedule' }).click()
    await detail.getByRole('heading', { name: 'Fest Schedule' }).waitFor()
    await detail.getByRole('link', { name: 'SSN Campus Navigator home' }).click()
    await detail.locator('.nav-bottom-sheet').waitFor({ timeout: 4000 })
  })
  await check('reloading an event trip cannot attach its event to a new library trip', async () => {
    await detail.reload()
    await detail.getByRole('textbox', { name: 'Search campus' }).fill('library')
    await detail.locator('.location-card').filter({ hasText: 'Central Library' }).first().getByRole('button', { name: 'Directions' }).click()
    await detail.getByRole('button', { name: 'Start Navigation', exact: true }).first().click()
    await detail.getByRole('button', { name: 'Drag or tap to resize navigation details' }).click()
    await detail.locator('.nav-bottom-expanded-content').waitFor()
    assert.equal(await detail.locator('.nav-bottom-sheet').getByText('Lights! Camera! Sale!', { exact: true }).count(), 0)
  })
  await detail.close()

  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await context.setOffline(true)
  await page.reload()
  await archive.getByRole('link', { name: /Just a Minute/ }).click()
  await page.getByRole('heading', { name: 'Just a Minute (JAM)' }).waitFor()
  await page.getByText('Central Seminar Hall', { exact: true }).waitFor()
  await page.getByRole('button', { name: /Get Directions/ }).click()
  await page.getByRole('button', { name: /Start Navigation/ }).waitFor()
  assert.equal(await page.locator('.event-qr-img').count(), 0)
  assert.deepEqual(workerRequests, [])
  assert.deepEqual(external, [])
  assert.deepEqual(fixtureErrors, [])
  if (failures.length) throw new AggregateError(failures, 'Instincts archive regression failures')
  console.log('PASS: 50 archive links, separate published events, venue details, local directions, offline event page and zero Worker or third-party requests.')
} finally {
  await browser?.close()
  await fixture.close()
}
