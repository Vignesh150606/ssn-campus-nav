import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { eventId, eventName, pendingId, snapshotPath, startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const playwright = process.env.PLAYWRIGHT_MODULE_PATH || 'playwright'
// Route service-worker-owned subrequests when supported by Playwright.
process.env.PLAYWRIGHT_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'
const { chromium } = require(playwright)
const budget = JSON.parse(await readFile(new URL('./network-budget.json', import.meta.url), 'utf8'))
const { current, targets, staticVersionPolls } = budget
const basemap = JSON.parse(await readFile(new URL('../src/map/campusBasemap.json', import.meta.url), 'utf8'))
const imageSize = basemap.tileSize * basemap.pixelRatio
const start = { latitude: 12.75137, longitude: 80.204085, accuracy: 5 }
const requests = { worker: [], static: [], mocked: [] }
const isTilePath = path => /^\/tiles\/\d+\/\d+\/\d+\.png$/.test(path)
const external = []
const issues = new Set()
const completedPhases = new Set()
const scenarioFailures = []
const settle = () => new Promise(resolve => setTimeout(resolve, 350))
const minute = 60_000
const snapshotStateKey = 'ssn_campus_static_snapshot_refresh_v1'
let phase = 'setup'

const fixture = await startBudgetServer({
  phase: () => phase,
  record: (row, type) => requests[type].push(row),
  onError: message => issues.add(message),
})

async function openProfile(browser, { locks = true, random = 0.5, mobile = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1,
    permissions: ['geolocation'], geolocation: start, serviceWorkers: 'allow',
  })
  await context.addInitScript(({ locks, random, snapshotStateKey, snapshotPath }) => {
    Math.random = () => random
    if (!locks) Object.defineProperty(navigator, 'locks', { value: undefined })
    globalThis.budgetDeadlineWrites = []
    let snapshotInProgress = false
    const fetch = window.fetch
    window.fetch = function (resource, options) {
      const url = new URL(resource instanceof Request ? resource.url : resource, location.origin)
      if (url.pathname === snapshotPath) snapshotInProgress = true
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
  }, { locks, random, snapshotStateKey, snapshotPath })
  const isExternal = url => ['http:', 'https:'].includes(url.protocol) && url.origin !== fixture.origin
  context.on('request', request => {
    const url = new URL(request.url())
    if (isExternal(url)) external.push({ host: url.host, phase })
    if (isExternal(url)) {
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
    issues.add('Unmocked external request: ' + url.host + url.pathname)
    await route.abort()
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

async function loadedTiles(page, zoom) {
  // Each PNG holds tileSize * pixelRatio pixels but the layer still lays it out at tileSize CSS pixels.
  await page.waitForFunction(({ zoom, imageSize, tileSize }) => !document.querySelector('.leaflet-zoom-anim') && [...document.querySelectorAll('img.leaflet-tile-loaded')].some(img => {
    const url = new URL(img.src)
    return img.naturalWidth === imageSize && img.width === tileSize && url.origin === location.origin &&
      (zoom == null || url.pathname.startsWith('/tiles/' + zoom + '/'))
  }), { zoom: zoom ?? null, imageSize, tileSize: basemap.tileSize })
}

async function pinchToMaxZoom(context, page, map) {
  const { x, y, width, height } = await map.boundingBox()
  const cdp = await context.newCDPSession(page)
  const centerX = x + width / 2
  const centerY = y + height * 0.63
  const touch = (type, spread) => cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: spread == null ? [] : [-spread, spread].map((offset, id) => ({
      x: centerX + offset, y: centerY, id,
    })),
  })
  try {
    await touch('touchStart', 33)
    for (let spread = 37; spread <= 77; spread += 4) {
      await touch('touchMove', spread)
    }
    await touch('touchEnd')
    await loadedTiles(page, basemap.maxZoom)
  } finally {
    await cdp.detach()
  }
}

async function expectLocalFonts(page) {
  const available = await page.evaluate(async () => {
    const faces = [
      ['400 16px Inter', 'Inter', 'normal'],
      ['italic 400 16px Inter', 'Inter', 'italic'],
      ['700 16px "Space Grotesk"', 'Space Grotesk', 'normal'],
      ['500 16px "JetBrains Mono"', 'JetBrains Mono', 'normal'],
    ]
    return Promise.all(faces.map(async ([query, family, style]) => {
      const fonts = await document.fonts.load(query, 'Campus A1')
      return fonts.some(face => face.status === 'loaded' && face.style === style &&
        face.family.replace(/['"]/g, '') === family)
    }))
  })
  assert.deepEqual(available, [true, true, true, true], 'All four self-hosted font faces must render')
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
  return rows('static', phases).filter(request => request.path === snapshotPath).length
}

function countPayloads(phases) {
  return rows('static', phases).filter(request => /^\/data\/snapshot\.[a-f0-9]{64}\.json$/.test(request.path)).length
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
    await expectLocalFonts(page)
    assert.equal(countSnapshots(['cold']), 1, 'Cold load must fetch one static pointer')
    assert.equal(countPayloads(['cold']), 1, 'Cold load must fetch one static payload')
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
    // The reroute log is off in production; this field-test flag turns it on.
    await page.evaluate(() => localStorage.setItem('ssn-debug', '1'))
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
    await page.getByRole('button', { name: 'Close route preview' }).click()
    await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  })
  await run('scheduleClosures', async () => {
    await expectClosure(page)
    await page.getByRole('link', { name: 'Fest Schedule' }).click()
    await page.getByText(eventName, { exact: true }).waitFor()
    await during(page, 31_000, tick => tick(31_000))
  })
  await run('campusHelp', async () => {
    async function ask(question) {
      await page.getByRole('textbox', { name: 'Ask a campus question' }).fill(question)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
    }
    await page.locator('.app-header .brand').click()
    await page.getByRole('link', { name: 'Ask Campus', exact: true }).click()
    await page.getByRole('heading', { name: 'Ask Campus' }).waitFor()
    // Use the fixture's name so this check also works after the event ends.
    await ask('When is ' + eventName + '?')
    await page.getByRole('heading', { name: eventName, exact: true }).waitFor()
    await page.getByRole('link', { name: 'Details for ' + eventName, exact: true }).waitFor()

    await context.setOffline(true)
    try {
      await page.reload()
      await page.getByRole('heading', { name: 'Ask Campus' }).waitFor()
      // Clear the saved conversation so an old answer cannot satisfy the
      // assertion that a freshly opened offline page can read its schedule.
      await page.getByRole('button', { name: 'Clear chat' }).click()
      await ask('Where is ' + eventName + '?')
      await page.getByRole('heading', { name: eventName, exact: true }).waitFor()
      await ask('main auditorium enga irukku')
      await page.getByRole('link', { name: 'Navigate to Main Auditorium', exact: true }).click()
      await page.getByRole('button', { name: 'Start Navigation', exact: true }).first().waitFor()
      await page.goBack()
      await page.getByRole('heading', { name: 'Ask Campus' }).waitFor()
      await page.getByRole('link', { name: 'Navigate to Main Auditorium', exact: true }).waitFor()
      await page.getByRole('heading', { name: eventName, exact: true }).waitFor()
      await ask('Report a problem')
      await page.getByText('The report form is not available yet.', { exact: true }).waitFor()
      assert.equal(await page.getByRole('link', { name: 'Open report form' }).count(), 0)
    } finally {
      await context.setOffline(false)
    }
  })
  // The budget key keeps its name. QR codes are now an admin download for
  // printing, so a visitor event page must not ask the Worker for one.
  await run('eventQr', async () => {
    await page.goto(fixture.origin + '/event/' + eventId)
    await page.getByRole('heading', { name: eventName }).waitFor()
    await page.getByRole('button', { name: /Share Event Link/ }).waitFor()
    await page.getByRole('button', { name: /Share Event Link/ }).scrollIntoViewIfNeeded()
    assert.equal(await page.locator('.event-qr-img').count(), 0, 'The visitor event page must not show a QR image')
  })
  phase = 'setup'
  const maps = await openProfile(browser, { mobile: true })
  try {
    await maps.page.goto(fixture.origin)
    await home(maps.page)
    await controlled(maps.page)
    await loadedTiles(maps.page, 17)
    await run('tileCoverage', async () => {
      const tab = maps.page
      const map = tab.locator('.leaflet-container').first()
      const zoomOut = map.locator('.leaflet-control-zoom-out')
      const zoomIn = map.locator('.leaflet-control-zoom-in')
      await pinchToMaxZoom(maps.context, tab, map)
      assert.equal(await zoomIn.getAttribute('aria-disabled'), 'true')
      await map.press('Minus')
      await loadedTiles(tab, 17)
      await map.press('Minus')
      await loadedTiles(tab, 16)
      await map.press('Minus')
      await loadedTiles(tab, 15)
      assert.equal(await zoomOut.getAttribute('aria-disabled'), 'true')
      await map.press('Minus')
      for (let zoom = 15; zoom <= 18; zoom++) {
        await loadedTiles(tab, zoom)
        await map.press('ArrowLeft')
        await map.press('ArrowRight')
        if (zoom < 18) await map.press('Equal')
      }
      assert.equal(await zoomIn.getAttribute('aria-disabled'), 'true')
      await map.press('Equal')
      await loadedTiles(tab, 18)
    })
    await run('tileRotation', async () => {
      await preview(maps.page)
      await maps.page.getByRole('button', { name: 'Start Navigation', exact: true }).first().click()
      await maps.page.locator('.nav-instruction-card').waitFor()
      await maps.page.evaluate(() => {
        for (const type of ['deviceorientationabsolute', 'deviceorientation']) {
          window.dispatchEvent(new DeviceOrientationEvent(type, { alpha: 70, absolute: true }))
        }
      })
      await maps.page.waitForFunction(() => {
        const transform = document.querySelector('.leaflet-rotate-pane')?.style.transform || ''
        return Math.abs(Number(/rotate\(([-.\d]+)rad\)/.exec(transform)?.[1])) > 0.1
      })
      await loadedTiles(maps.page)
    })
    await run('tileOffline', async () => {
      // Check that the original view is in the service worker cache before
      // making a fresh offline navigation to the app.
      await maps.page.waitForFunction(async () => {
        const cache = await caches.open('map-tiles-static-v1')
        return (await cache.keys()).some(key => new URL(key.url).pathname.startsWith('/tiles/17/'))
      })
      await maps.context.setOffline(true)
      await maps.page.reload()
      await home(maps.page)
      await loadedTiles(maps.page, 17)
      await expectLocalFonts(maps.page)
    })
  } finally { await maps.context.close() }
  await run('tileMissing', async () => {
    const profile = await openProfile(browser)
    let missing
    let attempts = 0
    try {
      await profile.context.route(url => url.origin === fixture.origin && isTilePath(url.pathname), async route => {
        const url = new URL(route.request().url())
        missing ||= url.pathname
        if (url.pathname !== missing) return route.continue()
        attempts++
        await route.fulfill({ status: 404, headers: { 'Cache-Control': 'no-store' } })
      })
      await profile.page.goto(fixture.origin)
      await home(profile.page)
      await loadedTiles(profile.page, 17)
      await controlled(profile.page)
      await advance(profile.page, 1)
      assert.equal(attempts, 1, 'A missing tile must not retry while the user stays in the same view')
      await preview(profile.page)
    } finally { await profile.context.close() }
  })
  const admin = await context.newPage()
  await run('adminLogin', async () => {
    await admin.goto(fixture.origin + '/admin')
    await expectLocalFonts(admin)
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
          await advance(profile.page, 1)
          const before = countSnapshots([name])
          const deadline = (await snapshotState(profile.page)).nextAllowedAt
          assert.ok(await profile.page.evaluate(() => Date.now()) < deadline)
          await openSchedule(second)
          await settle()
          assert.equal(countSnapshots([name]), before, 'Late open must honor the shared deadline')
          assert.equal((await snapshotState(second)).nextAllowedAt, deadline)
          await advance(profile.page, 9)
        } else {
          await Promise.all([profile.page, second].map(openSchedule))
          if (oneHidden) await fixture.renamePublicEvent(eventName + ' Updated')
          await advance(profile.page, 10)
        }
        const shared = countSnapshots([name])
        assert.ok(shared >= 2 && shared <= staticVersionPolls[name], name + ': two tabs must share one ten-minute refresh budget: ' + shared)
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
        await during(profile.page, minutes * minute, async tick => {
          const end = await profile.page.evaluate(() => Date.now()) + minutes * minute
          let now = await profile.page.evaluate(() => Date.now())
          while (now < end) {
            const state = await snapshotState(profile.page)
            assert.ok(state.nextAllowedAt > now, 'A visible session must schedule its next poll')
            await tick(Math.min(end - now, state.nextAllowedAt - now))
            now = await profile.page.evaluate(() => Date.now())
          }
        })
        const writes = await deadlineWrites(profile.page)
        assertDeadline(writes[0], 132_000, 'Healthy snapshot refresh must apply +10% jitter')
        assert.equal(countSnapshots([name]), 1 + Math.floor(minutes * minute / 132_000), name + ' includes the opening fetch')
        assert.equal(countPayloads([name]), 1, 'Unchanged version never re-downloads the snapshot file')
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
        assert.ok(state.nextAllowedAt > now && state.nextAllowedAt <= now + 2 * minute, 'Rewrite a sane shared deadline')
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
      await claimant.addInitScript(snapshotPath => {
        const fetcher = window.fetch
        window.fetch = function (resource, options) {
          if (new URL(resource, location.origin).pathname === snapshotPath) {
            globalThis.budgetClaimedBeforeFetch = true
            return new Promise(() => {})
          }
          return fetcher.call(this, resource, options)
        }
      }, snapshotPath)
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
      assert.ok(until > 0 && until <= 2 * minute, 'The abandoned claim must expire within one interval')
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
      assert.ok(countSnapshots(['storageUnavailable']) >= 5, 'Storage-denied tab must refresh on its own deadline')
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

  for (const [name, status] of [['outageCold', 429], ['outageCold500', 500]]) {
    fixture.setOutage(status)
    await run(name, async () => {
      const fresh = await openProfile(browser)
      try {
        await fresh.page.goto(fixture.origin)
        await home(fresh.page)
        await fresh.page.locator('.leaflet-tile-loaded').first().waitFor()
        await controlled(fresh.page)
        await expectClosure(fresh.page)
        await fresh.page.getByRole('link', { name: 'Fest Schedule' }).click()
        await fresh.page.getByText(eventName, { exact: true }).waitFor()
        await fresh.page.locator('a.brand[href="/"]').click()
        await home(fresh.page)
        await preview(fresh.page)
        await fresh.page.getByRole('button', { name: 'Start Navigation', exact: true }).first().click()
        await fresh.page.locator('.nav-instruction-card').waitFor()
        await advance(fresh.page, 1)
        await fresh.page.locator('.nav-instruction-card').waitFor()
      } finally { await fresh.context.close() }
    })
  }
  fixture.setOutage(429)
  await run('quotaWorkerPaths', async () => {
    const profile = await openProfile(browser)
    try {
      await openSchedule(profile.page)
      for (const [path, method] of [
        ['/api/events/' + eventId + '/qr', 'GET'],
        ['/media/fixture', 'GET'],
        ['/api/admin/snapshots/publish', 'POST'],
      ]) {
        const status = await profile.page.evaluate(async ({ path, method }) => (await fetch(path, { method })).status,
          { path, method })
        assert.equal(status, 429, 'The local quota failure must reach ' + path)
      }
      await profile.page.getByText(eventName, { exact: true }).waitFor()
    } finally { await profile.context.close() }
  })
  fixture.setOutage(0)
  fixture.setStaticOutage(true)
  await run('outageWarm', async () => {
    await page.goto(fixture.origin + '/events')
    await page.getByText(eventName, { exact: true }).waitFor()
    await advance(page, 30)
    const attempts = countSnapshots(['outageWarm'])
    assert.equal(attempts, 3, 'Wait through three static refresh failures before suspending automatic refresh')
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
  fixture.setStaticOutage(false)
  await run('publication', async () => {
    const profile = await openProfile(browser, { random: 0.75 })
    try {
      await openSchedule(profile.page)
      const deadline = (await snapshotState(profile.page)).nextAllowedAt
      await fixture.renamePublicEvent(eventName + ' Published')
      const until = deadline - await profile.page.evaluate(() => Date.now())
      assert.ok(until > 0 && until <= 144_000, 'A visible profile must check within one jittered interval')
      await during(profile.page, until + 500, tick => tick(until + 500))
      await profile.page.getByText(eventName + ' Published', { exact: true }).waitFor()
      assert.equal(countSnapshots(['publication']), 2)
      assert.equal(countPayloads(['publication']), 2)
    } finally {
      await profile.context.close()
      await fixture.renamePublicEvent(eventName)
    }
  })
  await run('invalidRelease', async () => {
    const { context, page } = await openProfile(browser)
    try {
      await openSchedule(page)
      const saved = fixture.version()
      // The schedule can render before the initial poll records its outcome.
      await page.waitForFunction(key => Number.isFinite(JSON.parse(localStorage.getItem(key))?.savedAt), snapshotStateKey)
      const savedAt = (await snapshotState(page)).savedAt
      const mismatch = '1'.repeat(64)
      const invalidJson = '{"bad":'
      const corruptHash = createHash('sha256').update(invalidJson).digest('hex')
      const contentPath = hash => 'snapshot.' + hash + '.json'
      fixture.overridePayload(contentPath(mismatch), '{}')
      fixture.overridePayload(contentPath(corruptHash), invalidJson)
      for (const bad of [
        { ...saved, sequence: saved.sequence - 1 },
        { ...saved, sequence: saved.sequence + 1, schemaVersion: 2 },
        { ...saved, sequence: saved.sequence + 1, hash: mismatch, file: contentPath(mismatch) },
        { ...saved, sequence: saved.sequence + 1, hash: corruptHash, file: contentPath(corruptHash) },
      ]) {
        fixture.overrideVersion(JSON.stringify(bad))
        // Opening a missing event gives access to the existing explicit Retry.
        // Age the previous manual attempt before exercising the next failure.
        await page.goto(fixture.origin + '/event/network-budget-missing-event')
        const retry = page.getByRole('button', { name: 'Retry', exact: true })
        await retry.waitFor()
        const beforeRetry = await snapshotState(page)
        // An older (rolled-back) pointer is ignored: it records no failure.
        const older = bad.sequence < saved.sequence
        const expectedFailures = older ? (beforeRetry.failures ?? 0) : beforeRetry.stopped ? 1 : beforeRetry.failures + 1
        await during(page, 30_001, tick => tick(30_001))
        await responseTo(page, 'GET', snapshotPath, () => retry.click())
        // A response can arrive before the client validates it and stores backoff.
        await page.waitForFunction(({ key, manualAllowedAt, failures }) => {
          const state = JSON.parse(localStorage.getItem(key))
          return state?.manualAllowedAt > manualAllowedAt && (state.failures ?? 0) === failures
        }, { key: snapshotStateKey, manualAllowedAt: beforeRetry.manualAllowedAt ?? 0, failures: expectedFailures })
        await retry.waitFor()
        await openSchedule(page)
        assert.equal((await snapshotState(page)).savedAt, savedAt, 'Rejected release must preserve the saved snapshot age')
      }
      assert.equal(countSnapshots(['invalidRelease']), 5, 'All four invalid pointers must be tested after the opening poll')
      assert.equal(countPayloads(['invalidRelease']), 3, 'Unsupported and rolled-back pointers must not fetch their file')
    } finally {
      fixture.overrideVersion(undefined)
      await context.close()
    }
  })
  await run('staleCachedPointer', async () => {
    const profile = await openProfile(browser)
    try {
      await openSchedule(profile.page)
      await controlled(profile.page)
      // Let the active worker cache the current pointer before replacing it
      // with a stale cache entry and losing the static network connection.
      await advance(profile.page, 2)
      const saved = (await snapshotState(profile.page)).savedAt
      const old = { ...fixture.version(), sequence: fixture.version().sequence - 1 }
      await profile.page.evaluate(async old => {
        const cache = await caches.open('snapshot-version-v1')
        await cache.put('/data/version.json', Response.json(old))
      }, old)
      let revalidations = 0
      await profile.context.route(url => url.pathname === snapshotPath, async route => {
        const request = route.request()
        assert.ok(request.serviceWorker(), 'Network-first must revalidate from the service worker')
        revalidations++
        // Abort the real worker fetch before TCP. A dropped socket lets
        // Chromium retry internally and obscures how many fetches Workbox issued.
        const url = new URL(request.url())
        requests.static.push({ host: url.host, path: url.pathname, method: request.method(), phase, bytes: 0 })
        await route.abort('internetdisconnected')
      })
      await advance(profile.page, 3)
      assert.equal((await snapshotState(profile.page)).savedAt, saved)
      assert.equal((await snapshotState(profile.page)).failures, 1)
      assert.equal(countPayloads(['staleCachedPointer']), 1)
      assert.ok(countSnapshots(['staleCachedPointer']) <= staticVersionPolls.staleCachedPointer,
        'staleCachedPointer exceeded its static version poll budget')
      assert.equal(revalidations, 1, 'The worker revalidates at most once for the failed pointer poll')
      await profile.page.getByText(eventName, { exact: true }).waitFor()
    } finally {
      await profile.context.close()
    }
  })
  phase = 'setup'
  fixture.setLegacyServiceWorker(true)
  const upgrading = await openProfile(browser)
  await openSchedule(upgrading.page)
  await controlled(upgrading.page)
  assert.equal(await upgrading.page.locator('html').getAttribute('data-build'), 'legacy-worker-snapshot')
  assert.equal(rows('worker', ['setup']).filter(request => request.path === '/snapshots/campus.json').length, 1)
  await run('serviceWorkerUpgrade', async () => {
    const { context, page: legacy } = upgrading
    try {
      await fixture.renamePublicEvent(eventName + ' After upgrade')
      fixture.updateServiceWorker()
      fixture.setLegacyServiceWorker(false)
      await legacy.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => null))
      await legacy.waitForFunction(async () => Boolean((await navigator.serviceWorker.ready).waiting))
      await legacy.getByText(eventName, { exact: true }).waitFor()
      assert.equal(await legacy.locator('html').getAttribute('data-build'), 'legacy-worker-snapshot',
        'A waiting worker must not cause legacy JavaScript to reload')
      await legacy.close()
      await fixture.waitForWorkerActivation()
      const page = watchPage(await context.newPage())
      await page.goto(fixture.origin + '/events')
      await page.getByText(eventName + ' After upgrade', { exact: true }).waitFor()
      await controlled(page)

      // Exercise a later upgrade with the real guarded app and built worker.
      // The existing navigation event is also emitted by a live route.
      const nav = active => page.evaluate(active => window.dispatchEvent(new CustomEvent('campus:navigation-state', { detail: { active } })), active)
      await nav(true)
      await page.evaluate(() => { window.budgetUpgradePage = true })
      await fixture.renamePublicEvent(eventName + ' Guarded update')
      fixture.updateServiceWorker()
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => null))
      const notice = page.getByRole('status').filter({ hasText: 'Update ready' })
      await notice.waitFor()
      const foreground = () => page.evaluate(() => {
        window.budgetSetVisibility('hidden')
        window.budgetSetVisibility('visible')
      })
      await foreground()
      assert.equal(await page.evaluate(() => window.budgetUpgradePage), true, 'Update cannot reload during active navigation')
      assert.equal(await page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).waiting)), true)
      await nav(false)
      assert.equal(await page.evaluate(() => window.budgetUpgradePage), true, 'End of navigation does not apply updates without another open')
      await Promise.all([page.waitForEvent('domcontentloaded'), foreground()])
      assert.equal(await page.evaluate(() => window.budgetUpgradePage), undefined, 'Idle foreground must apply the waiting update')
      await advance(page, 3)
      await page.getByText(eventName + ' Guarded update', { exact: true }).waitFor()
      assert.equal(countPayloads(['serviceWorkerUpgrade']), 2, 'New app reads the current pointer and downloads each changed payload')
    } finally {
      fixture.setLegacyServiceWorker(false)
      await context.close()
      await fixture.renamePublicEvent(eventName)
    }
  })

  // Every budgeted scenario must ask only for files that exist. A missing tile or snapshot
  // file is answered with index.html and status 200, so it would otherwise go unnoticed.
  const missed = fixture.missingRequests()
  if (missed.length) {
    scenarioFailures.push(new Error('Scenarios requested missing static paths: ' + missed.map(row => row.phase + ' ' + row.path).join(', ')))
  }
  fixture.clearMissingRequests()

  // The probes below request missing files on purpose, so they run outside the budgeted
  // phases and add no ceilings.
  async function probe(name, action) {
    phase = name
    const failed = scenarioFailures.length
    try { await action() }
    catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error
      scenarioFailures.push(new Error(name + ': ' + error.message, { cause: error }))
    }
    await settle()
    assert.equal(issues.size, 0, [...issues].join('\n'))
    if (scenarioFailures.length === failed) console.log('PASS probe ' + name)
  }
  await probe('swMissingAssets', async () => {
    const { context, page } = await openProfile(browser)
    try {
      await page.goto(fixture.origin)
      await home(page)
      await controlled(page)
      const missingTile = '/tiles/18/1/1.png'
      const missingPayload = '/data/snapshot.' + 'ab'.repeat(32) + '.json'
      const realPayload = '/data/' + fixture.version().file
      const realTile = await page.evaluate(() => new URL(document.querySelector('img.leaflet-tile-loaded').src).pathname)
      const held = () => page.evaluate(async () => {
        const out = {}
        for (const name of await caches.keys()) {
          const cache = await caches.open(name)
          out[name] = await Promise.all((await cache.keys()).map(async request =>
            ({ path: new URL(request.url).pathname, type: (await cache.match(request)).headers.get('content-type') })))
        }
        return out
      })
      const answers = await page.evaluate(paths => Promise.all(paths.map(async path => {
        const response = await fetch(path)
        return { path, status: response.status, type: response.headers.get('content-type') }
      })), [realTile, realPayload, missingTile, missingPayload])
      for (const answer of answers.slice(2)) {
        assert.ok(answer.status === 200 && /^text\/html/.test(answer.type), 'A missing static file must be answered like production (200 text/html): ' + JSON.stringify(answer))
      }
      // Positive controls: the same rules do store the real files, so an empty result below means rejection.
      let stored = {}
      for (let attempt = 0; attempt < 40; attempt++) {
        stored = await held()
        if (stored['map-tiles-static-v1']?.some(entry => entry.path === realTile) &&
          stored['snapshot-payload-v1']?.some(entry => entry.path === realPayload)) break
        await settle()
      }
      await settle()
      stored = await held()
      assert.ok(stored['map-tiles-static-v1']?.some(entry => entry.path === realTile), 'The worker must store a real tile')
      assert.ok(stored['snapshot-payload-v1']?.some(entry => entry.path === realPayload), 'The worker must store a real snapshot payload')
      const violations = []
      for (const [cacheName, bad, type] of [['map-tiles-static-v1', missingTile, /^image\/png/], ['snapshot-payload-v1', missingPayload, /^application\/json/]]) {
        if (stored[cacheName].some(entry => entry.path === bad)) violations.push(cacheName + ' stored the missing file ' + bad)
        for (const entry of stored[cacheName].filter(entry => !type.test(entry.type))) violations.push(cacheName + ' holds ' + entry.type + ' at ' + entry.path)
      }
      assert.deepEqual(violations, [], 'The service worker must reject HTML answers for missing files')
      assert.deepEqual(fixture.missingRequests().map(row => row.path).sort(), [missingPayload, missingTile].sort(),
        'Both missing files must have reached the network, not a cache')
      fixture.clearMissingRequests()
    } finally { await context.close() }
  })
  async function rejectedPayload(kind) {
    const { context, page } = await openProfile(browser)
    try {
      await openSchedule(page)
      await page.waitForFunction(key => Number.isFinite(JSON.parse(localStorage.getItem(key))?.savedAt), snapshotStateKey)
      const saved = fixture.version()
      const savedAt = (await snapshotState(page)).savedAt
      const invalidJson = '{"bad":'
      // 'json' publishes an invalid body. 'html' leaves the file unpublished, so the fallback answers.
      const hash = kind === 'json' ? createHash('sha256').update(invalidJson).digest('hex') : 'cd'.repeat(32)
      const file = 'snapshot.' + hash + '.json'
      if (kind === 'json') fixture.overridePayload(file, invalidJson)
      fixture.overrideVersion(JSON.stringify({ ...saved, sequence: saved.sequence + 1, hash, file }))
      await page.goto(fixture.origin + '/event/network-budget-missing-event')
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await retry.waitFor()
      const before = await snapshotState(page)
      const expected = before.stopped ? 1 : before.failures + 1
      await during(page, 30_001, tick => tick(30_001))
      await responseTo(page, 'GET', snapshotPath, () => retry.click())
      await page.waitForFunction(({ key, manualAllowedAt, failures }) => {
        const state = JSON.parse(localStorage.getItem(key))
        return state?.manualAllowedAt > manualAllowedAt && state.failures === failures
      }, { key: snapshotStateKey, manualAllowedAt: before.manualAllowedAt ?? 0, failures: expected })
      // A retry loop would fetch the payload again during this wait.
      await settle()
      await settle()
      const state = await snapshotState(page)
      const last = (await deadlineWrites(page)).at(-1)
      return {
        expected, failures: state.failures, keptSavedAt: state.savedAt === savedAt,
        nextDelay: state.nextAllowedAt - last.at, manualDelay: state.manualAllowedAt - last.at,
        payloadFetches: rows('static', [phase]).filter(row => row.path === '/data/' + file).length,
      }
    } finally {
      fixture.overrideVersion(undefined)
      await context.close()
    }
  }
  await probe('htmlSnapshotPayload', async () => {
    const json = await rejectedPayload('json')
    fixture.clearMissingRequests()
    const html = await rejectedPayload('html')
    assert.equal(html.failures, html.expected, 'A rejected HTML payload must count as exactly one failure')
    assert.ok(html.keptSavedAt, 'A rejected HTML payload must preserve the saved snapshot age')
    assert.equal(html.payloadFetches, 1, 'A rejected HTML payload must be fetched once, with no retry loop')
    assert.ok(Math.abs(html.nextDelay - json.nextDelay) <= 1_000 && Math.abs(html.manualDelay - json.manualDelay) <= 1_000,
      'An HTML payload must back off like any other invalid payload: ' + JSON.stringify({ json, html }))
    assert.deepEqual(fixture.missingRequests().map(row => row.path), ['/data/snapshot.' + 'cd'.repeat(32) + '.json'])
    fixture.clearMissingRequests()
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
  const tiles = staticFiles.filter(request => isTilePath(request.path))
  return {
    phase: name, static: staticFiles.length, worker: worker.length,
    versionPolls: countSnapshots([name]), versionCeiling: staticVersionPolls[name],
    payloads: countPayloads([name]), workerCeiling: ceiling,
    tiles: tiles.length,
    tileBytes: tiles.reduce((sum, request) => sum + request.bytes, 0),
    thirdParty: external.filter(request => request.phase === name).length,
    mocked: rows('mocked', [name]).length,
    localBytes: [...worker, ...staticFiles].reduce((sum, request) => sum + request.bytes, 0),
  }
})
console.table(table)
console.log('Third-party requests across all phases (including setup): ' + external.length)
if (scenarioError) throw scenarioError
if (scenarioFailures.length) {
  for (const error of scenarioFailures) console.error(error.toString())
  throw new AggregateError(scenarioFailures, 'Network-budget scenario assertions failed')
}
assert.equal(issues.size, 0, [...issues].join('\n'))
assert.equal(completedPhases.size, Object.keys(current).length, 'Some budget scenarios did not run')
for (const row of table) {
  assert.ok(row.worker <= row.workerCeiling, row.phase + ' exceeded its Worker budget')
  assert.ok(row.versionPolls <= row.versionCeiling, row.phase + ' exceeded its static version poll budget')
}
for (const type of Object.keys(requests)) assert.equal(rows(type, ['exitNavigation']).length, 0, 'Exiting navigation must make zero ' + type + ' requests')
assert.equal(requests.worker.filter(request => request.path === '/api/analytics/events').length, 0, 'Analytics must be off by default')
assert.equal(requests.worker.filter(request => ['/api/route', '/api/graph'].includes(request.path)).length, 0, 'Navigation must not call the route or graph API')

const visitor = Object.keys(current).filter(name => !name.startsWith('admin'))
assert.deepEqual(rows('worker', visitor.filter(name => name !== 'quotaWorkerPaths'))
  .map(request => request.method + ' ' + request.path), [], 'Visitor scenarios must make no Worker calls')
const actual = {
  cold: rows('worker', ['cold']).length,
  warm: rows('worker', ['warm']).length,
  route: rows('worker', ['route', 'reroute']).length,
  gps: rows('worker', ['gps']).length,
  snapshotsPerForegroundSession: rows('worker', visitor).filter(request => request.path.startsWith('/snapshots/')).length,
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
