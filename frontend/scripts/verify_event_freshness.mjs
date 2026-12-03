/* Visitor freshness against the Cloudflare build: staff edits made through the
 * real Worker (in-memory SQLite), published as static snapshots. No production
 * data or third-party requests. Needs npm.cmd run build:cloudflare and
 * PLAYWRIGHT_MODULE_PATH. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { eventId, eventName, pendingId, snapshotPath, startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'eventFreshness', onError: error => errors.push(error), record: () => {} })
// One poll interval is 120 s with 20% jitter.
const POLL = 150_000
// Past the longest wait after two failed polls (10 min with 20% jitter).
const AFTER_BACKOFF = 13 * 60_000
const pendingName = 'Network Budget Pending Event'
const road = { id: 'seg_main_spine', name: 'Main Road Spine' }

let token
async function admin(method, path, body) {
  const response = await fetch(fixture.origin + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  })
  assert(response.ok, `${method} ${path} answered ${response.status}: ${response.ok ? '' : await response.text()}`)
  return response.json()
}
async function change(method, path, body) {
  await admin(method, path, body)
  await fixture.publish()
}

let browser
try {
  token = (await admin('POST', '/api/admin/login', { username: 'owner', password: fixture.password })).access_token
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  const requests = [], external = []
  context.on('request', request => {
    const url = new URL(request.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    if (url.origin !== fixture.origin) external.push(url.origin)
    requests.push(url.pathname)
  })
  const workerRequests = () => requests.filter(path => /^\/(?:api|snapshots|media)(?:\/|$)/.test(path))
  let tilesBlocked = 0
  await context.route('**/tiles/**', route => { tilesBlocked++; return route.abort('failed') })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => errors.push(error.message))
  const heading = name => page.getByRole('heading', { name, exact: true })
  const text = name => page.getByText(name, { exact: true })
  const notPublished = () => page.getByText('This event is not in the published schedule.', { exact: false })
  const poll = () => page.clock.fastForward(POLL)

  await page.clock.install({ time: new Date() })
  await page.goto(`${fixture.origin}/event/${pendingId}`)
  await notPublished().waitFor()
  assert.deepEqual(workerRequests(), [], 'A valid published schedule without the event must not cause live lookups')
  await change('PATCH', `/api/admin/events/${pendingId}/verify`)
  await poll()
  await heading(pendingName).waitFor()
  assert.equal(await notPublished().count(), 0, 'Successful publication must clear the initial error screen')
  await change('PATCH', `/api/admin/events/${pendingId}`, { name: 'QA Edited' })
  await poll()
  await heading('QA Edited').waitFor()
  await change('PATCH', `/api/admin/events/${pendingId}/reject`)
  await poll()
  await notPublished().waitFor()
  assert.equal(await heading('QA Edited').count(), 0, 'Withdrawal removes the old event detail')
  await admin('PATCH', `/api/admin/events/${pendingId}`, { name: 'QA Reapproved' })
  await change('PATCH', `/api/admin/events/${pendingId}/verify`)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await heading('QA Reapproved').waitFor()
  console.log('PASS: missing/pending event -> approval recovery -> edit -> withdrawal -> explicit retry, without Worker calls.')

  await page.goto(`${fixture.origin}/events`)
  await text('QA Reapproved').first().waitFor()
  await change('PATCH', `/api/admin/events/${pendingId}`, { name: 'QA Schedule Update' })
  await poll()
  await text('QA Schedule Update').first().waitFor()
  fixture.setStaticOutage(true)
  const failedPoll = page.waitForResponse(response => new URL(response.url()).pathname === snapshotPath && response.status() === 429)
  await poll()
  await failedPoll
  await text('QA Schedule Update').first().waitFor()
  await page.reload()
  await text('QA Schedule Update').first().waitFor()
  assert.deepEqual(workerRequests(), [], 'Saved data must avoid Worker calls when the snapshot is unavailable after reopening')
  fixture.setStaticOutage(false)
  await admin('DELETE', `/api/admin/events/${eventId}`)
  await change('DELETE', `/api/admin/events/${pendingId}`)
  await page.clock.fastForward(AFTER_BACKOFF)
  await page.getByText('No current events posted.', { exact: true }).waitFor()
  assert.equal(await text('QA Schedule Update').count(), 0)
  assert.equal(await text(eventName).count(), 0)
  console.log('PASS: schedule refresh, static pointer outage, real IndexedDB reload, recovery and confirmed-empty deletion.')

  await page.goto(fixture.origin)
  const directions = () => page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
  const start = () => page.getByRole('button', { name: 'Start Navigation', exact: true }).first().waitFor()
  const banner = () => page.getByRole('status').filter({ hasText: road.name })
  await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
  await directions()
  await start()
  assert.equal(await banner().count(), 0)
  async function waitForRoad(closed) {
    await page.waitForFunction(([id, expected]) => new Promise(resolve => {
      const open = indexedDB.open('ssn-campus-offline', 3)
      open.onsuccess = () => {
        const db = open.result, read = db.transaction('bundle-cache').objectStore('bundle-cache').get('road-segments')
        read.onsuccess = () => { resolve(read.result?.data?.find(row => row.id === id)?.closed === expected); db.close() }
      }
    }), [road.id, closed])
  }
  async function cancelPreview() {
    await page.getByRole('button', { name: 'Close route preview', exact: true }).click()
  }
  await change('PATCH', `/api/admin/road-segments/${road.id}/close`)
  await poll()
  await waitForRoad(true)
  await cancelPreview()
  await directions()
  await banner().waitFor()
  await change('PATCH', `/api/admin/road-segments/${road.id}/open`)
  await poll()
  await waitForRoad(false)
  await cancelPreview()
  await directions()
  await start()
  assert.equal(await banner().count(), 0)
  console.log('PASS: published closure/reopening changes the next local route; no frozen closure copy.')

  // Cross the analytics flush interval, hide and reconnect: still no telemetry.
  await page.clock.fastForward(61_000)
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  })
  await page.clock.fastForward(1_000)
  assert(tilesBlocked > 0, 'The route preview must have run with map tiles unavailable')
  assert.deepEqual(workerRequests(), [], 'No Worker calls, including analytics and QR')
  assert.deepEqual(external, [], 'No third-party requests')
  assert.deepEqual(errors, [])
  console.log(`PASS: route preview with tiles unavailable; zero Worker requests; ${requests.filter(path => path === snapshotPath).length} static pointer requests.`)
  await context.close()
} finally {
  await browser?.close()
  await fixture.close()
}
