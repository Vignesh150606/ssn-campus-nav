import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { eventId, eventName, pendingId, snapshotPath, startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const playwright = process.env.PLAYWRIGHT_MODULE_PATH || 'playwright'
// Route service-worker-owned subrequests when supported by Playwright.
process.env.PLAYWRIGHT_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'
const { chromium } = require(playwright)
const budget = JSON.parse(await readFile(new URL('./network-budget.json', import.meta.url), 'utf8'))
const { current, targets, snapshotPaths } = budget
const bytesByHost = {
  'tile.openstreetmap.org': { body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xioAAAAASUVORK5CYII=', 'base64'), type: 'image/png' },
  'fonts.googleapis.com': { body: Buffer.alloc(0), type: 'text/css' },
  'fonts.gstatic.com': { body: Buffer.alloc(0), type: 'font/woff2' },
}
const start = { latitude: 12.75137, longitude: 80.204085, accuracy: 5 }
const requests = { worker: [], static: [], mocked: [] }
const issues = new Set()
const completedPhases = new Set()
const scenarioFailures = []
const settle = () => new Promise(resolve => setTimeout(resolve, 350))
const minute = 60_000
const snapshotStateKey = 'ssn_campus_snapshot_refresh_v1'
let phase = 'setup'

const fixture = await startBudgetServer({
  phase: () => phase,
  record: (row, type) => requests[type].push(row),
  onError: message => issues.add(message),
})

async function openProfile(browser, { locks = true, random = 0.5 } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ['geolocation'], geolocation: start, serviceWorkers: 'allow',
  })
  await context.addInitScript(({ locks, random, snapshotStateKey }) => {
    Math.random = () => random
    if (!locks) Object.defineProperty(navigator, 'locks', { value: undefined })
    globalThis.budgetDeadlineWrites = []
    let snapshotInProgress = false
    const fetch = window.fetch
    window.fetch = function (resource, options) {
      const url = new URL(resource instanceof Request ? resource.url : resource, location.origin)
      if (url.pathname === '/snapshots/campus.json') snapshotInProgress = true
      return fetch.call(this, resource, options)
    }
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === snapshotStateKey) {
        try {
          globalThis.budgetDeadlineWrites.push({ at: Date.now(), afterFetch: snapshotInProgress, ...JSON.parse(value) })
        }
        catch { /* The test may seed malformed storage. */ }
        snapshotInProgress = false
      }
      setItem.call(this, key, value)
    }
    let visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { get: () => globalThis.budgetInitiallyHidden ? 'hidden' : visibility })
    globalThis.budgetSetVisibility = next => {
      globalThis.budgetInitiallyHidden = false
      visibility = next
      document.dispatchEvent(new Event('visibilitychange'))
    }
  }, { locks, random, snapshotStateKey })
  const isExternal = url => ['http:', 'https:'].includes(url.protocol) && url.origin !== fixture.origin
  context.on('request', request => {
    const url = new URL(request.url())
    if (isExternal(url) && !Object.hasOwn(bytesByHost, url.hostname)) {
      issues.add('Unmocked external request: ' + url.host + url.pathname)
    }
  })
  await context.routeWebSocket('**/*', async socket => {
    const url = new URL(socket.url())
    issues.add('Unmocked WebSocket: ' + url.host + url.pathname)
    await socket.close()
  })
  await context.route(isExternal, async route => {
    const url = new URL(route.request().url())
    if (url.protocol !== 'https:' || !Object.hasOwn(bytesByHost, url.hostname)) {
      issues.add('Unmocked external request: ' + url.host + url.pathname)
      return route.abort()
    }
    const { body, type } = bytesByHost[url.hostname]
    requests.mocked.push({ host: url.host, path: url.pathname, method: route.request().method(), phase, bytes: body.length })
    await route.fulfill({ status: 200, contentType: type, body, headers: {
      'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=604800',
    } })
  })
  const page = await context.newPage()
  watchPage(page)
  await page.clock.install({ time: new Date() })
  return { context, page }
}

function watchPage(page) {
  page.setDefaultTimeout(12000)
  page.on('pageerror', () => issues.add('Unhandled page error during ' + phase))
  return page
}

async function run(name, action) {
  assert.ok(Object.hasOwn(current, name) && !completedPhases.has(name), 'Unexpected or repeated phase: ' + name)
  phase = name
  try { await action() }
  catch (error) {
    if (error.code !== 'ERR_ASSERTION' && !(error.name === 'TimeoutError' && !name.startsWith('admin'))) throw error
    scenarioFailures.push(new Error(name + ': ' + error.message, { cause: error }))
  }
  // Attribute async rendering and service-worker activity to the triggering phase.
  await settle()
  assert.equal(issues.size, 0, [...issues].join('\n'))
  completedPhases.add(name)
}

async function home(page) {
  await page.locator('.location-card').first().waitFor()
  await page.locator('.leaflet-container').waitFor()
}

async function controlled(page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
}

async function during(page, milliseconds, action) {
  const clock = page.context().clock
  await clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 200))
  const start = await page.evaluate(() => Date.now())
  try {
    await action(async duration => {
      await clock.fastForward(duration)
      await settle()
    })
    const elapsed = await page.evaluate(() => Date.now()) - start
    assert.ok(Math.abs(elapsed - milliseconds) <= 1_000,
      `${phase}: context clock must advance once per step (expected ${milliseconds}ms, got ${elapsed}ms)`)
  } finally {
    await clock.resume()
  }
}

async function advance(page, minutes) {
  await during(page, minutes * minute, async tick => {
    for (let i = 0; i < minutes; i++) await tick(minute)
  })
}

async function openSchedule(page) {
  await page.goto(fixture.origin + '/events')
  await page.getByText(eventName, { exact: true }).waitFor()
}

async function snapshotState(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), snapshotStateKey)
}

async function deadlineWrites(page) {
  return page.evaluate(() => globalThis.budgetDeadlineWrites)
}

function assertDeadline(write, delay, message) {
  assert.ok(write, message + ': missing deadline')
  assert.ok(Math.abs(write.nextAllowedAt - write.at - delay) <= 1_000,
    message + ': expected ' + delay + 'ms, got ' + (write.nextAllowedAt - write.at) + 'ms')
}

async function preview(page) {
  await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
  await page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
  await page.getByRole('button', { name: 'Start Navigation', exact: true }).first().waitFor()
}

async function expectClosure(page) {
  await page.waitForFunction(road => new Promise(resolve => {
    const open = indexedDB.open('ssn-campus-offline')
    open.onerror = () => resolve(false)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('bundle-cache')) {
        db.close()
        resolve(false)
        return
      }
      const request = db.transaction('bundle-cache').objectStore('bundle-cache').get('road-segments')
      request.onsuccess = () => {
        resolve(request.result?.data?.some(segment => segment.id === road && segment.closed) ?? false)
        db.close()
      }
      request.onerror = () => { db.close(); resolve(false) }
    }
  }), fixture.closedRoad)
}

async function responseTo(page, method, path, action, status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(result => new URL(result.url()).origin === fixture.origin
      && new URL(result.url()).pathname === path && result.request().method() === method),
    action(),
  ])
  assert.equal(response.status(), status, method + ' ' + path)
  return response
}

function rows(type, phases) {
  return requests[type].filter(request => phases.includes(request.phase))
}

function countSnapshots(phases) {
  return [...rows('worker', phases), ...rows('static', phases)]
    .filter(request => snapshotPaths.includes(request.path)).length
}

let browser
let scenarioError
try {
  // The local proxy denies any request that does not pass through the
  // fixture or Playwright allowlist.
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
    headless: true,
    args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
  })
  const first = await openProfile(browser)
  const { context, page } = first
  await run('cold', async () => {
    await page.goto(fixture.origin)
    await home(page)
    await controlled(page)
    await expectClosure(page)
  })
  await run('warm', async () => {
    await page.reload()
    await home(page)
    await controlled(page)
  })
  await run('route', () => preview(page))
  await run('gps', async () => {
    await page.getByRole('button', { name: 'Start Navigation', exact: true }).first().click()
    await page.locator('.nav-instruction-card').waitFor()
    await page.evaluate(() => {
      globalThis.budgetIntervals = 0
      globalThis.budgetIntervalId = setInterval(() => globalThis.budgetIntervals++, 30_000)
    })
    // Advance one interval at a time so each application timer can fire.
    await during(page, 120_000, async tick => {
      for (let interval = 0; interval < 4; interval++) {
        await context.setGeolocation({ ...start, longitude: start.longitude - interval * 0.000025 })
        await tick(30_000)
      }
    })
    const intervals = await page.evaluate(() => {
      clearInterval(globalThis.budgetIntervalId)
      return globalThis.budgetIntervals
    })
    assert.ok(intervals >= 4, 'GPS must span four foreground refresh intervals')
    await page.locator('.nav-instruction-card').waitFor()
  })
  await run('reroute', async () => {
    await during(page, 3_600, async tick => {
      for (let fix = 0; fix < 6; fix++) {
        await context.setGeolocation({ latitude: 12.7544 + fix * 0.000002, longitude: 80.195, accuracy: 5 })
        await tick(600)
      }
    })
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ssn-reroute-debug-log') || '[]')
      .some(entry => entry.responseSource === 'client' && entry.responsePathLength > 1))
  })
  await run('exitNavigation', async () => {
    await page.getByRole('button', { name: 'Exit navigation' }).click()
    await page.locator('.nav-instruction-card').waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('dialog', { name: 'Route feedback' }).count(), 0)
  })
  await run('location', async () => {
    await page.goto(fixture.origin + '/location/main-canteen')
    await page.getByRole('button', { name: 'Start Navigation', exact: true }).first().waitFor()
  })
  await run('scheduleClosures', async () => {
    await expectClosure(page)
    await page.getByRole('link', { name: 'Fest Schedule' }).click()
    await page.getByText(eventName, { exact: true }).waitFor()
    await during(page, 31_000, tick => tick(31_000))
  })
  await run('eventQr', async () => {
    await responseTo(page, 'GET', '/api/events/' + eventId + '/qr', async () => {
      await page.goto(fixture.origin + '/event/' + eventId)
      await page.getByRole('heading', { name: eventName }).waitFor()
    })
  })
  const admin = await context.newPage()
  await run('adminLogin', async () => {
    await admin.goto(fixture.origin + '/admin')
    await admin.getByRole('textbox', { name: 'Username' }).fill('owner')
    await admin.getByLabel('Access key').fill(fixture.password)
    await responseTo(admin, 'POST', '/api/admin/login', () => admin.getByRole('button', { name: 'Sign in', exact: true }).click())
    await admin.getByRole('button', { name: 'Approve' }).waitFor()
  })
  await run('adminEdit', async () => {
    await responseTo(admin, 'PATCH', '/api/admin/events/' + pendingId + '/verify', () => admin.getByRole('button', { name: 'Approve' }).click())
    assert.equal(fixture.pendingEventWasApproved(), true)
  })
  await run('adminPublish', async () => {
    await responseTo(admin, 'POST', '/api/admin/snapshots/publish', () => admin.getByRole('button', { name: 'Publish public data' }).click())
    await admin.close()
  })

  await run('visibleTenMinutes', async () => {
    await page.goto(fixture.origin + '/events')
    await page.getByText(eventName, { exact: true }).waitFor()
    await advance(page, 10)
    assert.ok(countSnapshots(['visibleTenMinutes']) >= 2, 'Visible refresh timer must run')
  })
  await run('hiddenTenMinutes', async () => {
    await page.evaluate(() => globalThis.budgetSetVisibility('hidden'))
    await advance(page, 10)
  })
  for (const name of ['twoTabs', 'twoTabsOneHidden', 'lateTab', 'fallbackTwoTabs', 'fallbackOneHidden']) {
    await run(name, async () => {
      const fallback = name.startsWith('fallback')
      const oneHidden = ['twoTabsOneHidden', 'fallbackOneHidden'].includes(name)
      const profile = await openProfile(browser, { locks: !fallback })
      try {
        const second = watchPage(await profile.context.newPage())
        let hiddenRequests = 0
        second.on('request', request => {
          if (new URL(request.url()).pathname === snapshotPath) hiddenRequests++
        })
        if (oneHidden) {
          await second.addInitScript(() => { globalThis.budgetInitiallyHidden = true })
        }
        if (name === 'lateTab') {
          await openSchedule(profile.page)
          await advance(profile.page, 4)
          const before = countSnapshots([name])
          const deadline = (await snapshotState(profile.page)).nextAllowedAt
          assert.ok(await profile.page.evaluate(() => Date.now()) < deadline)
          await openSchedule(second)
          await settle()
          assert.equal(countSnapshots([name]), before, 'The minute-four open must honor the shared deadline')
          assert.equal((await snapshotState(second)).nextAllowedAt, deadline)
          await advance(profile.page, 6)
        } else {
          await Promise.all([profile.page, second].map(openSchedule))
          if (oneHidden) await fixture.renamePublicEvent(eventName + ' Updated')
          await advance(profile.page, 10)
        }
        const shared = countSnapshots([name])
        assert.ok(shared >= 2 && shared <= 3, name + ': two tabs must share one ten-minute refresh budget: ' + shared)
        if (fallback) {
          const writes = (await deadlineWrites(profile.page)).concat(await deadlineWrites(second))
          assert.ok(writes.some(write => write.claim), 'The storage-claim fallback must claim before fetching')
        }
        if (oneHidden) {
          await second.getByText(eventName + ' Updated', { exact: true }).waitFor()
          assert.equal(hiddenRequests, 0, 'Hidden tab reads the updated IndexedDB snapshot without fetching')
        }
      } finally {
        await profile.context.close()
        if (oneHidden) await fixture.renamePublicEvent(eventName)
      }
    })
  }

  for (const [name, minutes] of [['sessionTwoMinutes', 2], ['sessionTenMinutes', 10], ['sessionThirtyMinutes', 30]]) {
    await run(name, async () => {
      const profile = await openProfile(browser, { random: 0.75 })
      try {
        await openSchedule(profile.page)
        await advance(profile.page, minutes)
        const writes = await deadlineWrites(profile.page)
        assertDeadline(writes[0], 330_000, 'Healthy snapshot refresh must apply +10% jitter')
        assert.equal(countSnapshots([name]), 1 + Math.floor(minutes * minute / 330_000), name + ' includes the opening fetch')
      } finally { await profile.context.close() }
    })
  }

  await run('invalidDeadlines', async () => {
    for (const value of [86_400_000, -1, 'garbage']) {
      const profile = await openProfile(browser)
      try {
        await profile.context.addInitScript(({ key, value }) => {
          const now = Date.now()
          localStorage.setItem(key, value === 'garbage' ? value : JSON.stringify({
            nextAllowedAt: value < 0 ? value : now + value,
            claimUntil: value < 0 ? value : now + value,
            failures: 0, stopped: false,
          }))
        }, { key: snapshotStateKey, value })
        const before = countSnapshots(['invalidDeadlines'])
        await openSchedule(profile.page)
        assert.equal(countSnapshots(['invalidDeadlines']), before + 1, 'An invalid stored deadline must permit the opening fetch')
        const state = await snapshotState(profile.page)
        const now = await profile.page.evaluate(() => Date.now())
        assert.ok(state.nextAllowedAt > now && state.nextAllowedAt <= now + 5 * minute, 'Rewrite a sane shared deadline')
      } finally { await profile.context.close() }
    }
  })

  await run('manualRefresh', async () => {
    const profile = await openProfile(browser)
    try {
      const tab = profile.page
      await tab.goto(fixture.origin + '/event/network-budget-missing-event')
      const retry = tab.getByRole('button', { name: 'Retry', exact: true })
      await retry.waitFor()
      await during(tab, 30_000, async tick => {
        assert.equal(countSnapshots(['manualRefresh']), 1, 'Missing event uses the initial snapshot')
        await responseTo(tab, 'GET', snapshotPath, () => retry.click())
        await retry.waitFor()
        assert.equal(countSnapshots(['manualRefresh']), 2, 'First manual Retry bypasses the automatic deadline')
        await retry.click()
        await retry.waitFor()
        await tick(29_999)
        await retry.click()
        await retry.waitFor()
        assert.equal(countSnapshots(['manualRefresh']), 2, 'Manual Retry must be limited to one request every 30 seconds')
        await tick(1)
        await responseTo(tab, 'GET', snapshotPath, () => retry.click())
        assert.equal(countSnapshots(['manualRefresh']), 3, 'Manual Retry can bypass the shared deadline again at 30 seconds')
      })
    } finally { await profile.context.close() }
  })

  await run('abandonedClaim', async () => {
    const profile = await openProfile(browser, { locks: false })
    try {
      const claimant = profile.page
      await claimant.addInitScript(() => {
        const fetcher = window.fetch
        window.fetch = function (resource, options) {
          if (new URL(resource, location.origin).pathname === '/snapshots/campus.json') {
            globalThis.budgetClaimedBeforeFetch = true
            return new Promise(() => {})
          }
          return fetcher.call(this, resource, options)
        }
      })
      await claimant.goto(fixture.origin + '/events')
      await claimant.waitForFunction(() => globalThis.budgetClaimedBeforeFetch)
      const claim = await snapshotState(claimant)
      assert.ok(claim.claim && claim.claimUntil > 0, 'Claim must be written before fetch')
      assert.equal(countSnapshots(['abandonedClaim']), 0, 'The claimant must close before issuing any snapshot request')
      await claimant.close()
      const successor = watchPage(await profile.context.newPage())
      await successor.goto(fixture.origin + '/events')
      await successor.getByRole('link', { name: 'Fest Schedule' }).waitFor()
      const until = claim.nextAllowedAt - await successor.evaluate(() => Date.now())
      assert.ok(until > 0 && until <= 5 * minute, 'The abandoned claim must expire within one interval')
      await during(successor, until + 750, tick => tick(until + 750))
      await successor.getByText(eventName, { exact: true }).waitFor()
      assert.equal(countSnapshots(['abandonedClaim']), 1, 'A surviving tab recovers within one scheduled interval')
    } finally { await profile.context.close() }
  })

  await run('storageUnavailable', async () => {
    const profile = await openProfile(browser, { locks: false })
    try {
      const tab = profile.page
      await openSchedule(tab)
      await tab.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() {
        throw new DOMException('Storage disabled by browser test', 'SecurityError')
      } }))
      await openSchedule(tab)
      assert.equal(countSnapshots(['storageUnavailable']), 1, 'Fresh IndexedDB snapshot survives reload with storage denied')
      await advance(tab, 10)
      assert.equal(countSnapshots(['storageUnavailable']), 3, 'Storage-denied tab must refresh on its own deadline')
      await tab.getByText(eventName, { exact: true }).waitFor()
    } finally { await profile.context.close() }
  })

  phase = 'setup'
  const outageProfiles = []
  for (const locks of [true, false]) {
    const profile = await openProfile(browser, { locks, random: 0.25 })
    await openSchedule(profile.page)
    const peers = await Promise.all(Array.from({ length: 2 }, () => profile.context.newPage()))
    const tabs = [profile.page, ...peers.map(watchPage)]
    await Promise.all(peers.map(openSchedule))
    outageProfiles.push({ ...profile, tabs })
  }

  fixture.setOutage()
  const fresh = await openProfile(browser)
  await run('outageCold', async () => {
    await fresh.page.goto(fixture.origin)
    await home(fresh.page)
    await fresh.page.locator('.leaflet-tile-loaded').first().waitFor()
    await controlled(fresh.page)
    await preview(fresh.page)
    await fresh.page.getByRole('button', { name: 'Start Navigation', exact: true }).first().click()
    await fresh.page.locator('.nav-instruction-card').waitFor()
    await advance(fresh.page, 1)
    await fresh.page.locator('.nav-instruction-card').waitFor()
    await fresh.context.close()
  })
  await run('outageWarm', async () => {
    await page.goto(fixture.origin + '/events')
    await page.getByText(eventName, { exact: true }).waitFor()
    await advance(page, 30)
    const attempts = countSnapshots(['outageWarm'])
    assert.equal(attempts, 3, 'Wait through three quota failures before suspending automatic refresh')
    await advance(page, 30)
    assert.equal(countSnapshots(['outageWarm']), attempts, 'Automatic refresh stays suspended')
    await page.getByText(eventName, { exact: true }).waitFor()
    await page.locator('a.brand[href="/"]').click()
    await home(page)
    await preview(page)
    const roadStatus = await page.locator('.offline-indicator').getAttribute('title')
    assert.match(roadStatus, /Road status: \d/, 'Keep the saved road-status timestamp visible during quota exhaustion')
    assert.equal(countSnapshots(['outageWarm']), attempts)
  })
  for (const [index, name] of ['outageThreeTabs', 'fallbackOutageThreeTabs'].entries()) {
    await run(name, async () => {
      const profile = outageProfiles[index]
      try {
        await advance(profile.page, 30)
        const attempts = countSnapshots([name])
        assert.equal(attempts, 3, name + ': three visible tabs must share the three-failure cutoff')
        const writes = (await Promise.all(profile.tabs.map(deadlineWrites))).flat()
        for (const failures of [1, 2, 3]) {
          // The final write for a failure removes its claim and retains the previous saved copy.
          const outcome = writes.find(write => write.afterFetch && write.failures === failures && !write.claim)
          assertDeadline(outcome, 270_000 * 2 ** (failures - 1), '429 backoff after failure ' + failures)
        }
        for (const tab of profile.tabs) {
          assert.ok((await snapshotState(tab)).stopped)
          await tab.getByText(eventName, { exact: true }).waitFor()
        }
        await advance(profile.page, 30)
        assert.equal(countSnapshots([name]), attempts, name + ': all tabs stay suspended after the shared cutoff')
      } finally { await profile.context.close() }
    })
  }
} catch (error) {
  // Playwright call logs from admin phases may include the fixture key.
  scenarioError = phase.startsWith('admin') ? new Error('Admin scenario failed: ' + phase + ' (' + error.name + ')') : error
} finally {
  try { await browser?.close() } finally { await fixture.close() }
}

const table = Object.entries(current).map(([name, ceiling]) => {
  const worker = rows('worker', [name])
  const staticFiles = rows('static', [name])
  return {
    phase: name, static: staticFiles.length, worker: worker.length,
    snapshot: countSnapshots([name]), ceiling,
    mocked: rows('mocked', [name]).length,
    localBytes: [...worker, ...staticFiles].reduce((sum, request) => sum + request.bytes, 0),
  }
})
console.table(table)
if (scenarioError) throw scenarioError
if (scenarioFailures.length) {
  for (const error of scenarioFailures) console.error(error.toString())
  throw new AggregateError(scenarioFailures, 'Network-budget scenario assertions failed')
}
assert.equal(issues.size, 0, [...issues].join('\n'))
assert.equal(completedPhases.size, Object.keys(current).length, 'Some budget scenarios did not run')
for (const row of table) assert.ok(row.worker <= row.ceiling, row.phase + ' exceeded its Worker budget')
for (const type of Object.keys(requests)) assert.equal(rows(type, ['exitNavigation']).length, 0, 'Exiting navigation must make zero ' + type + ' requests')
assert.equal(requests.worker.filter(request => request.path === '/api/analytics/events').length, 0, 'Analytics must be off by default')
assert.equal(requests.worker.filter(request => ['/api/route', '/api/graph'].includes(request.path)).length, 0, 'Navigation must not call the route or graph API')

const visitor = Object.keys(current).filter(name => !name.startsWith('admin'))
const allowedVisitorCalls = new Set([
  'GET ' + snapshotPath,
  'GET /api/events/' + eventId + '/qr',
])
for (const request of rows('worker', visitor)) {
  const endpoint = request.method + ' ' + request.path
  assert.ok(allowedVisitorCalls.has(endpoint), 'Unexpected visitor Worker path: ' + endpoint)
}
const actual = {
  cold: rows('worker', ['cold']).length,
  warm: rows('worker', ['warm']).length,
  route: rows('worker', ['route', 'reroute']).length,
  gps: rows('worker', ['gps']).length,
  snapshotsPerForegroundSession: Math.max(countSnapshots(['cold']),
    countSnapshots(['warm', 'route', 'gps', 'reroute', 'exitNavigation', 'location', 'scheduleClosures', 'eventQr'])),
}
let unexpected = false
for (const [name, { ceiling, expected }] of Object.entries(targets)) {
  const passed = actual[name] <= ceiling
  assert.ok(expected === 'pass' || expected === 'fail', 'Invalid expected target result for ' + name)
  const label = passed ? (expected === 'pass' ? 'PASS' : 'XPASS') : (expected === 'fail' ? 'XFAIL' : 'FAIL')
  console.log(label + ' target ' + name + ': ' + actual[name] + ' / ' + ceiling)
  unexpected ||= (passed ? 'pass' : 'fail') !== expected
}
assert.ok(!unexpected, 'Target outcomes changed. Investigate failures or tighten the corresponding current budgets and mark achieved targets pass.')
console.log('PASS: current network budgets, zero analytics, real service-worker flows, bounded quota outage and target ratchet.')
