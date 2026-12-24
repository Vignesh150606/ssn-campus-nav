/* Staff console against the Cloudflare build and the real Worker on in-memory
 * SQLite. No live credentials, production data or third-party requests.
 * Needs npm.cmd run build:cloudflare and PLAYWRIGHT_MODULE_PATH. */
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { pendingId, startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const assets = new URL('../.cloudflare/output/v1/workers/default/assets/', import.meta.url)
const shots = new URL('../../.gate-logs/', import.meta.url)
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'adminEntry', onError: error => errors.push(error), record: () => {} })
const ownedEventName = 'Fest Admin Owned Fixture Event'
const dataPath = /^\/(?:api|data|snapshots|media)\//

async function adminAPI(path, token, body) {
  const response = await fetch(fixture.origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  })
  assert(response.ok, `${path} answered ${response.status}: ${response.ok ? '' : await response.text()}`)
  return response.json()
}

let browser
try {
  const sw = await readFile(new URL('sw.js', assets), 'utf8')
  const adminHTML = await readFile(new URL('admin/index.html', assets), 'utf8')
  const adminEntry = adminHTML.match(/src="\/(assets\/admin-[^"]+\.js)"/)[1]
  assert(!sw.includes(`url:"${adminEntry}"`), 'Visitor precache must exclude admin entry')
  assert(!sw.includes('url:"admin/index.html"'), 'Visitor precache must exclude admin HTML')
  for (const name of ['FestAdminDashboard', 'AccountSettings', 'AdminAnalytics', 'ManageFestAdmins', 'DevTools']) {
    assert(!new RegExp(`url:"assets/${name}-`).test(sw), `${name} must not be precached`)
  }
  // Hosting is Cloudflare static assets: /admin is served from admin/index.html or the SPA fallback,
  // and must never run the Worker first.
  const hosting = await readFile(new URL('../cloudflare.config.ts', import.meta.url), 'utf8')
  assert(hosting.includes("notFoundHandling: 'single-page-application'") || hosting.includes('notFoundHandling: "single-page-application"'), 'Unknown paths must fall back to the SPA')
  function checkStaticAdmin(config) {
    const rules = /runWorkerFirst\s*:\s*\[([^\]]*)\]/.exec(config)
    assert.ok(rules, 'Expected a literal Worker-first list')
    const paths = rules[1].split(',').map(item => item.trim()).filter(Boolean)
      .map(item => /^(['"])([^'"]+)\1$/.exec(item)?.[2])
    assert.deepEqual(paths, ['/api', '/api/*', '/snapshots/*', '/media/*'], '/admin must be served as a static asset')
  }
  checkStaticAdmin(hosting)
  for (const path of ['/admin', '/admin/*', '/*']) {
    const altered = hosting.replace(/runWorkerFirst\s*:\s*\[/, match => match + "'" + path + "', ")
    assert.throws(() => checkStaticAdmin(altered), /admin must be served/)
  }

  // A fest admin with one event of their own, created through the real API.
  const owner = await adminAPI('/api/admin/login', null, { username: 'owner', password: fixture.password })
  const fest = await adminAPI('/api/admin/fest-admins', owner.access_token, { username: 'qa-fest' })
  const festLogin = await adminAPI('/api/admin/login', null, { username: fest.username, password: fest.generated_password })
  await adminAPI('/api/admin/events', festLogin.access_token, {
    name: ownedEventName, fest: 'Demo Fest', department: 'CSE', location_id: 'cse-block', date: new Date().toISOString().slice(0, 10),
    start_time: '09:00', end_time: '17:00', description: 'Isolated fest admin data',
  })

  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
  const context = await browser.newContext({ viewport: { width: 320, height: 700 } })
  const requests = [], external = []
  context.on('request', request => {
    const url = new URL(request.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    if (url.origin !== fixture.origin) external.push(url.origin)
    requests.push(url.pathname)
  })
  await context.addInitScript(() => {
    window.qaGPSRequests = 0
    navigator.geolocation.watchPosition = () => { window.qaGPSRequests++; return 1 }
    navigator.geolocation.getCurrentPosition = () => { window.qaGPSRequests++ }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => errors.push(error.message))
  const heading = name => page.getByRole('heading', { name, exact: true })
  const button = name => page.getByRole('button', { name, exact: true })
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  async function signIn(username, key) {
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill(username)
    await page.getByLabel('Access key', { exact: true }).fill(key)
    await button('Sign in').click()
  }

  await page.goto(`${fixture.origin}/admin`)
  await heading('Staff sign-in').waitFor()
  assert.equal(await page.locator('.app-header, .install-prompt, .leaflet-container, .dev-panel').count(), 0)
  assert.equal(await page.evaluate(() => window.qaGPSRequests), 0)
  assert.deepEqual(requests.filter(path => dataPath.test(path)), [],
    'Login must not request health, snapshots, graph, locations, or API data')
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0,
    'Admin entry must not install the visitor PWA')
  assert.equal(await fits(), true)
  await page.getByRole('button', { name: /Switch to .* theme/ }).click()
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: fileURLToPath(new URL('admin-login-320.png', shots)) })
  // Someone guessing at the form sends nothing to the server until the key at least has the right shape.
  const refused = page.getByRole('alert')
  await button('Sign in').click()
  await refused.filter({ hasText: 'Enter your username and access key.' }).waitFor()
  await signIn('owner', 'wrong-test-key')
  await refused.filter({ hasText: 'Invalid username or access key.' }).waitFor()
  assert.deepEqual(requests.filter(path => dataPath.test(path)), [], 'A guessed key must not reach the server')
  const checked = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/login')
  await signIn('owner', 'x'.repeat(43))
  assert.equal((await checked).status(), 401, 'The server refuses a wrong key of the right shape')
  await refused.filter({ hasText: 'Invalid username or access key.' }).waitFor()
  await signIn('owner', fixture.password)
  await heading('Campus administration').waitFor()
  await page.getByText('Super Admin', { exact: true }).waitFor()
  assert.equal(fixture.pendingEventWasApproved(), false)
  const row = page.locator('.staff-event-row').filter({ hasText: 'Network Budget Pending Event' })
  const approval = page.waitForResponse(response => new URL(response.url()).pathname === `/api/admin/events/${pendingId}/verify`)
  await row.getByRole('button', { name: '✓ Approve', exact: true }).click()
  assert.equal((await approval).status(), 200, 'Existing event approval must send its authenticated mutation')
  await row.getByText('Approved', { exact: true }).waitFor()
  assert.equal(fixture.pendingEventWasApproved(), true)

  await button('Add Event').click()
  await page.getByText('Add New Event', { exact: true }).waitFor()
  await button('Road Closures').click()
  await page.getByText('Toggle road segments on/off.', { exact: false }).waitFor()
  await button('Settings').click()
  await page.getByText('Signed in as', { exact: false }).waitFor()

  let publishCount = 0, releasePublish, publicationStarted
  const started = new Promise(resolve => { publicationStarted = resolve })
  await page.route('**/api/admin/snapshots/publish', async route => {
    assert.equal(route.request().method(), 'POST')
    assert.match(route.request().headers().authorization || '', /^Bearer \S+$/)
    publishCount++
    if (publishCount === 1) return route.fulfill({ status: 502, json: { detail: 'Snapshot upload failed.' } })
    await new Promise(resolve => { releasePublish = resolve; publicationStarted() })
    return route.continue()
  })
  await button('Publish public data').click()
  await page.getByRole('alert').filter({ hasText: 'Your saved changes remain intact' }).waitFor()
  await button('Publish public data').click()
  await started
  assert.equal(await button('Publishing…').isDisabled(), true)
  const published = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/snapshots/publish')
  releasePublish()
  assert.equal((await published).status(), 200, 'The real Worker accepts the publication')
  await page.getByRole('status').filter({ hasText: 'Public export is ready.' }).waitFor()
  assert.equal(publishCount, 2, 'Each explicit click sends one authenticated publish request')

  await page.reload()
  await heading('Campus administration').waitFor()
  assert.equal(await fits(), true)
  await page.screenshot({ path: fileURLToPath(new URL('admin-dashboard-320.png', shots)) })
  await button('Sign out').click()
  await heading('Staff sign-in').waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ssn_admin_token_v1')), null)

  await signIn(fest.username, fest.generated_password)
  await page.getByText('Role: Fest Admin', { exact: false }).waitFor()
  assert.equal(await button('Publish public data').count(), 0)
  await page.getByText(ownedEventName, { exact: true }).waitFor()
  assert.equal(await page.getByText('Network Budget Fixture Event', { exact: true }).count(), 0,
    'A Fest Admin sees only their own events')
  assert.equal(await button('Road Closures').count(), 0)
  await button('+ Add Fest Schedule').click()
  await button('Submit (pending review)').waitFor()
  await button('Sign out').click()
  assert.equal(await page.evaluate(() => window.qaGPSRequests), 0)
  console.log('PASS: independent login without visitor bootstrap; rejected login; both roles, approval, tabs, session reload and logout; 320px layout.')
  console.log('PASS: Super Admin publication failure/retry, disabled in-flight button, one POST per click; no publish control for Fest Admin.')

  await page.getByRole('link', { name: 'Open campus app', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Admin', exact: true }).count(), 0)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  // Let the visitor's own first load finish before measuring admin navigation.
  await page.waitForLoadState('networkidle')
  const before = requests.length
  await page.goto(`${fixture.origin}/admin/`)
  await heading('Staff sign-in').waitFor()
  await page.reload()
  await heading('Staff sign-in').waitFor()
  assert.deepEqual(requests.slice(before).filter(path => dataPath.test(path)), [],
    'A visitor service worker must not turn admin navigation into the visitor shell')
  assert.deepEqual(external, [], 'No third-party requests')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('PASS: hidden visitor admin link; existing visitor PWA active; admin direct navigation/reload bypasses its app-shell fallback.')
} finally {
  await browser?.close()
  await fixture.close()
}
