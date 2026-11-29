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
const settle = () => new Promise(resolve => setTimeout(resolve, 350))
const minute = 60_000
const snapshotStateKey = 'ssn_campus_snapshot_refresh_v1'
let phase = 'setup'

const fixture = await startBudgetServer({
  phase: () => phase,
  record: (row, type) => requests[type].push(row),
  onError: message => issues.add(message),
})

async function openProfile(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ['geolocation'], geolocation: start, serviceWorkers: 'allow',
  })
  await context.addInitScript(() => {
    Math.random = () => 0.5
    let visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { get: () => globalThis.budgetInitiallyHidden ? 'hidden' : visibility })
    globalThis.budgetSetVisibility = next => {
      globalThis.budgetInitiallyHidden = false
      visibility = next
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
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
  await action()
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

async function advance(page, minutes) {
  // Playwright shares one virtual clock across all pages in a browser context.
  const start = await page.evaluate(() => Date.now())
  for (let i = 0; i < minutes; i++) {
    await page.clock.fastForward(minute)
    await settle()
  }
  const elapsed = await page.evaluate(() => Date.now()) - start
  assert.ok(elapsed >= minutes * minute && elapsed < (minutes + 1) * minute,
    'The context clock must advance once per simulated minute')
}

async function openSchedule(page) {
  await page.goto(fixture.origin + '/events')
  await page.getByText(eventName, { exact: true }).waitFor()
}

async function snapshotState(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), snapshotStateKey)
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
    for (let interval = 0; interval < 4; interval++) {
      await context.setGeolocation({ ...start, longitude: start.longitude - interval * 0.000025 })
      await page.clock.fastForward(30_000)
      await settle()
    }
    const intervals = await page.evaluate(() => {
      clearInterval(globalThis.budgetIntervalId)
      return globalThis.budgetIntervals
    })
    assert.ok(intervals >= 4, 'GPS must span four foreground refresh intervals')
    await page.locator('.nav-instruction-card').waitFor()
  })
  await run('reroute', async () => {
    for (let fix = 0; fix < 6; fix++) {
      await context.setGeolocation({ latitude: 12.7544 + fix * 0.000002, longitude: 80.195, accuracy: 5 })
      await page.clock.fastForward(600)
      await settle()
    }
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
    await page.clock.fastForward(31_000)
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
  for (const name of ['twoTabs', 'twoTabsOneHidden', 'lateTab']) {
    await run(name, async () => {
      const profile = await openProfile(browser)
      const second = watchPage(await profile.context.newPage())
      let hiddenRequests = 0
      second.on('request', request => {
        if (new URL(request.url()).pathname === snapshotPath) hiddenRequests++
      })
      if (name === 'twoTabsOneHidden') {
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
        if (name === 'twoTabsOneHidden') await fixture.renamePublicEvent(eventName + ' Updated')
        await advance(profile.page, 10)
      }
      const shared = countSnapshots([name])
      assert.ok(shared >= 2 && shared <= 3, 'Two tabs must share one ten-minute refresh budget: ' + shared)
      if (name === 'twoTabsOneHidden') {
        await second.getByText(eventName + ' Updated', { exact: true }).waitFor()
        assert.equal(hiddenRequests, 0, 'Hidden tab reads the updated IndexedDB snapshot without fetching')
        await fixture.renamePublicEvent(eventName)
      }
      await profile.context.close()
    })
  }

  phase = 'setup'
  const outageTabs = await openProfile(browser)
  await openSchedule(outageTabs.page)
  const outagePeers = await Promise.all(Array.from({ length: 2 }, () => outageTabs.context.newPage()))
  await Promise.all(outagePeers.map(tab => openSchedule(watchPage(tab))))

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
    for (let interval = 0; interval < 2; interval++) {
      await fresh.page.clock.fastForward(30_000)
      await settle()
    }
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
  await run('outageThreeTabs', async () => {
    await advance(outageTabs.page, 30)
    const attempts = countSnapshots(['outageThreeTabs'])
    assert.equal(attempts, 3, 'Three visible tabs must share the three-failure cutoff')
    for (const tab of [outageTabs.page, ...outagePeers]) {
      assert.ok((await snapshotState(tab)).stopped)
      await tab.getByText(eventName, { exact: true }).waitFor()
    }
    await advance(outageTabs.page, 30)
    assert.equal(countSnapshots(['outageThreeTabs']), attempts, 'All tabs stay suspended after the shared cutoff')
    await outageTabs.context.close()
  })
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
