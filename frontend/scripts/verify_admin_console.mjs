/** Drives the admin console's destructive and one-time actions in a real browser
 * against the isolated local Worker fixture. No live data or third-party requests.
 * Needs npm.cmd run build:cloudflare and PLAYWRIGHT_MODULE_PATH. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const fixture = await startBudgetServer({ phase: () => 'admin', onError: error => errors.push(String(error)), record: () => {} })
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome' })

async function call(path, token, method = 'GET', body) {
  const response = await fetch(fixture.origin + path, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
  })
  assert.ok(response.ok, `${method} ${path} returned ${response.status}`)
  return response.json()
}
const signIn = (username, password) => call('/api/admin/login', null, 'POST', { username, password }).then(session => session.access_token)

async function open(username, key, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith(fixture.origin)) errors.push('Third-party request ' + request.url())
  })
  await page.goto(fixture.origin + '/admin')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Access key', { exact: true }).fill(key)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.locator('.staff-board').waitFor()
  return page
}

try {
  const owner = await signIn('owner', fixture.password)
  const fest = await call('/api/admin/fest-admins', owner, 'POST', { username: 'qa-console' })
  const festToken = await signIn('qa-console', fest.generated_password)
  const sample = {
    name: 'Console Check', fest: 'Invente', department: 'CSE', location_id: 'tcs-auditorium', date: '2027-03-12',
    start_time: '09:30', end_time: '10:30', description: 'Fixture', open_to_external: true, photo_urls: [],
  }
  await call('/api/admin/events', festToken, 'POST', sample)
  const status = async () => (await call('/api/admin/events', owner)).find(event => event.name === 'Console Check')?.status

  const page = await open('owner', fixture.password)
  const writes = []
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method() + ' ' + new URL(request.url()).pathname) })
  const row = page.locator('.staff-event-row').filter({ hasText: 'Console Check' })
  const dialog = page.locator('dialog.staff-dialog')
  const press = name => page.getByRole('button', { name, exact: true }).click()
  const more = async item => { if (!await item.locator('details[open]').count()) await item.locator('summary').click() }
  const done = text => page.getByRole('status').filter({ hasText: text }).waitFor()

  // Cancelling, or leaving the required note empty, must not change anything.
  await more(row)
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await row.getByRole('button', { name: 'Send back' }).click()
  await dialog.getByRole('button', { name: 'Send back' }).click()
  assert.ok(await dialog.isVisible(), 'A change request needs a note')
  assert.deepEqual(writes, [])
  await dialog.getByRole('textbox').fill('Add the room number')
  await dialog.getByRole('button', { name: 'Send back' }).click()
  await row.getByText('Requested changes: Add the room number').waitFor()
  assert.equal(await status(), 'needs_changes')

  // The organiser sees the note, edits, and the event returns to the queue.
  const organiser = await open('qa-console', fest.generated_password, 390)
  await organiser.getByText('Requested changes: Add the room number').waitFor()
  await organiser.getByRole('button', { name: 'Edit', exact: true }).click()
  assert.equal(await organiser.getByLabel('Event name').inputValue(), 'Console Check')
  await organiser.getByLabel('Room (optional)').fill('EEE-302')
  await organiser.getByLabel('End time').fill('09:00')
  await organiser.getByRole('button', { name: 'Save (back to review)' }).click()
  await organiser.getByText('End time must be after start time on the same day.').waitFor()
  await organiser.getByLabel('End time').fill('10:30')
  await organiser.getByRole('button', { name: 'Save (back to review)' }).click()
  await organiser.getByText('Saved. A Super Admin will review it.').waitFor()
  assert.equal(await status(), 'pending')

  // Closing a road names the places it cuts off, and only then sends the change.
  writes.length = 0
  await page.getByRole('button', { name: 'Road Closures', exact: true }).click()
  const road = page.getByRole('button', { name: /^Close Main Road Spine/ })
  await road.click()
  await dialog.getByText(/places lose directions from the main gate: .*CSE Block/).waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  assert.deepEqual(writes, [])
  await road.click()
  await dialog.getByRole('button', { name: 'Close road' }).click()
  await page.getByRole('button', { name: /^Reopen Main Road Spine/ }).waitFor()
  assert.deepEqual(writes, ['PATCH /api/admin/road-segments/seg_main_spine/close'])
  await page.getByRole('button', { name: /^Reopen Main Road Spine/ }).click()
  await road.waitFor()
  assert.equal(writes.at(-1), 'PATCH /api/admin/road-segments/seg_main_spine/open')

  // Delete works once confirmed.
  await page.getByRole('button', { name: /^Events/ }).click()
  await more(row)
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await dialog.getByRole('button', { name: 'Delete event' }).click()
  await row.waitFor({ state: 'detached' })
  assert.equal(await status(), undefined)

  // Approving one event and then the next at once must save both.
  for (const name of ['First Quick', 'Second Quick']) await call('/api/admin/events', festToken, 'POST', { ...sample, name })
  await page.reload()
  await page.locator('.staff-event-row').filter({ hasText: 'Second Quick' }).waitFor()
  await page.evaluate(() => {
    for (const name of ['First Quick', 'Second Quick']) {
      const item = [...document.querySelectorAll('.staff-event-row')].find(element => element.textContent.includes(name))
      item.querySelector('.is-primary').click()
    }
  })
  for (const name of ['First Quick', 'Second Quick']) {
    await page.locator('.staff-event-row').filter({ hasText: name }).getByText('Approved', { exact: true }).waitFor()
  }

  // An approved event offers its QR code and page, and can still be taken back.
  const approved = page.locator('.staff-event-row').filter({ hasText: 'First Quick' })
  const download = page.waitForEvent('download')
  await approved.getByRole('button', { name: 'QR ↓' }).click()
  assert.match((await download).suggestedFilename(), /-qr\.svg$/)
  await more(approved)
  assert.match(await approved.getByRole('link', { name: /^Open event page/ }).getAttribute('href'), /^\/event\/.+/)
  await approved.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Event name').fill('First Quick (moved)')
  await press('Save changes')
  await approved.getByText('First Quick (moved)').waitFor()
  await approved.getByText('Approved', { exact: true }).waitFor()
  await approved.getByRole('button', { name: 'Send back' }).click()
  await dialog.getByRole('textbox').fill('Wrong hall')
  await dialog.getByRole('button', { name: 'Send back' }).click()
  await approved.getByText('Requested changes: Wrong hall').waitFor()

  // Add Event: Cancel saves nothing, and saving puts the event in the queue.
  await press('Add Event')
  await press('Cancel')
  await press('Add Event')
  await page.getByLabel('Event name').fill('Added By Owner')
  await page.getByLabel(/^Fest/).fill('Invente')
  await page.getByLabel('Organising department').fill('CSE')
  await page.getByLabel('Description').fill('Fixture')
  await page.getByLabel(/^Date/).fill('2027-03-13')
  await page.getByLabel('Start time').fill('10:00')
  await page.getByLabel('End time').fill('11:00')
  await press('Save event for approval')
  await page.locator('.staff-event-row').filter({ hasText: 'Added By Owner' }).getByText('Pending Review').waitFor()

  const added = page.locator('.staff-event-row').filter({ hasText: 'Added By Owner' })
  await added.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Start time').fill('10:30')
  await press('Save changes')
  await added.getByText('10:30–11:00').waitFor()
  await added.getByText('Pending Review').waitFor()

  // Two people on one event: the later save or approval from an old copy is refused, and typed text is kept.
  await call('/api/admin/events', festToken, 'POST', { ...sample, name: 'Shared Event' })
  await organiser.reload()
  await page.reload()
  const shared = page.locator('.staff-event-row').filter({ hasText: 'Shared Event' })
  const theirs = organiser.locator('.staff-event-row').filter({ hasText: 'Shared Event' })
  const editRoom = async (view, target, room, save) => {
    await target.getByRole('button', { name: 'Edit', exact: true }).click()
    await view.getByLabel('Room (optional)').fill(room)
    if (save) await view.getByRole('button', { name: save }).click()
  }
  const room = async () => (await call('/api/admin/events', owner)).find(event => event.name === 'Shared Event').room_number
  await editRoom(page, shared, 'OWNER-1')
  await editRoom(organiser, theirs, 'FEST-1', 'Save (back to review)')
  await theirs.waitFor()
  await press('Save changes')
  await page.getByRole('alert').filter({ hasText: 'This event changed after you opened it' }).waitFor()
  assert.equal(await page.getByLabel('Room (optional)').inputValue(), 'OWNER-1', 'The typed change stays in the form')
  assert.equal(await room(), 'FEST-1', 'The organiser\'s change survives')
  await press('Cancel')
  await editRoom(page, shared, 'OWNER-2', 'Save changes')
  await shared.waitFor()
  assert.equal(await room(), 'OWNER-2', 'Trying again from the latest copy saves')
  await editRoom(organiser, theirs, 'FEST-2', 'Save (back to review)')
  await organiser.getByRole('alert').filter({ hasText: 'This event changed after you opened it' }).waitFor()
  await organiser.getByRole('button', { name: 'Cancel' }).click()
  await editRoom(organiser, theirs, 'FEST-3', 'Save (back to review)')
  await theirs.waitFor()
  assert.equal(await room(), 'FEST-3')
  await shared.getByRole('button', { name: '✓ Approve' }).click()
  await page.getByRole('alert').filter({ hasText: 'This event changed after you opened it' }).waitFor()
  await shared.getByText('Pending Review').waitFor()
  await shared.getByRole('button', { name: '✓ Approve' }).click()
  await shared.getByText('Approved', { exact: true }).waitFor()

  // A Fest Admin's own form submits an event to the queue. A long list can be searched.
  await organiser.getByRole('button', { name: '+ Add Fest Schedule' }).click()
  await organiser.getByLabel('Event name').fill('From The Department')
  await organiser.getByLabel('Description').fill('Fixture')
  await organiser.getByLabel('Organising department').fill('CSE')
  await organiser.getByLabel(/^Date/).fill('2027-03-12')
  await organiser.getByLabel('Start time').fill('12:00')
  await organiser.getByLabel('End time').fill('13:00')
  await organiser.getByRole('button', { name: 'Submit (pending review)' }).click()
  await organiser.locator('.staff-event-row').filter({ hasText: 'From The Department' }).getByText('Pending Review').waitFor()
  for (let count = 0; count < 6; count++) await call('/api/admin/events', festToken, 'POST', { ...sample, name: `Filler ${count}` })
  await page.reload()
  await page.getByLabel('Find an event').fill('from the dep')
  await page.waitForFunction(() => document.querySelectorAll('.staff-event-row').length === 1)
  await page.getByText('From The Department').waitFor()

  // Settings: the schedule switch saves both ways.
  await press('Settings')
  await press('Turn schedule off')
  await page.getByRole('button', { name: 'Turn schedule on' }).waitFor()
  assert.equal((await call('/api/admin/snapshots/status', owner)).schedule_enabled, false)
  await press('Turn schedule on')
  await page.getByRole('button', { name: 'Turn schedule off' }).waitFor()
  assert.equal((await call('/api/admin/snapshots/status', owner)).schedule_enabled, true)

  // Settings: each Fest Admin control changes who can sign in.
  const canSignIn = key => fetch(fixture.origin + '/api/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'qa-helper', password: key }),
  }).then(response => response.ok)
  await page.getByLabel('Username', { exact: true }).fill('qa-helper')
  await press('Create')
  const firstKey = (await dialog.locator('.staff-key').innerText()).trim()
  await page.keyboard.press('Escape')
  assert.ok(await dialog.isVisible(), 'Escape must not discard a Fest Admin key')
  await press('Copy key')
  await page.getByRole('button', { name: 'Copied' }).waitFor()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), firstKey)
  await press('I have saved it')
  assert.ok(await canSignIn(firstKey))
  const helper = page.locator('.staff-row').filter({ hasText: 'qa-helper' })
  await helper.getByRole('button', { name: 'Disable' }).click()
  await dialog.getByRole('button', { name: 'Disable' }).click()
  await helper.getByRole('button', { name: 'Enable' }).waitFor()
  assert.ok(!await canSignIn(firstKey), 'A disabled Fest Admin cannot sign in')
  await helper.getByRole('button', { name: 'Enable' }).click()
  await helper.getByRole('button', { name: 'Disable' }).waitFor()
  assert.ok(await canSignIn(firstKey))
  await helper.getByRole('button', { name: 'Replace access key' }).click()
  await dialog.getByRole('button', { name: 'Replace key' }).click()
  const secondKey = (await dialog.locator('.staff-key').innerText()).trim()
  await press('I have saved it')
  assert.ok(!await canSignIn(firstKey), 'A replaced key stops working')
  assert.ok(await canSignIn(secondKey))
  await helper.getByRole('button', { name: 'Delete' }).click()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await helper.waitFor({ state: 'detached' })
  assert.ok(!await canSignIn(secondKey), 'A deleted Fest Admin cannot sign in')
  await press('Show activity log')
  await page.getByText('Fest Admin deleted').first().waitFor()

  // Settings: a new username applies at once. Publish then sends one request.
  await page.getByText('Change username or access key').click()
  await page.getByLabel('Current access key').fill(fixture.password)
  await page.getByLabel('New username (optional)').fill('owner-two')
  await press('Save changes')
  await page.getByText('Signed in as owner-two.').waitFor()
  await signIn('owner-two', fixture.password)
  writes.length = 0
  await press('Publish public data')
  await done('Public export is ready.')
  assert.deepEqual(writes, ['POST /api/admin/snapshots/publish'])
  // With a deploy hook, the console follows the update: running, late, then live.
  const published = Date.now()
  let liveAt = published - 60_000
  await page.route('**/api/admin/snapshots/publish', route => route.fulfill({ json: { updating: true, version: published } }))
  await page.route('**/data/version.json', route => liveAt === null ? route.abort()
    : route.fulfill({ json: { sequence: 9, generatedAt: new Date(liveAt).toISOString() } }))
  await page.clock.install()
  await press('Publish public data')
  await page.getByText('Updating the site…').waitFor()
  await page.clock.runFor(60_000)
  assert.equal(await page.getByText('Live. Visitors have what you published.').count(), 0, 'An older release is not this one')
  liveAt = null
  await page.clock.runFor(10 * 60_000)
  await page.getByRole('alert').filter({ hasText: 'The update probably failed.' }).waitFor()
  liveAt = published
  await page.clock.runFor(11_000)
  await page.getByText('Live. Visitors have what you published.').waitFor()
  assert.equal(await page.getByRole('alert').filter({ hasText: 'probably failed' }).count(), 0)
  const afterLive = page.waitForRequest('**/data/version.json', { timeout: 1500 }).then(() => true, () => false)
  await page.clock.runFor(30_000)
  assert.equal(await afterLive, false, 'Checking stops once the update is live')
  await page.unroute('**/api/admin/snapshots/publish')
  await page.unroute('**/data/version.json')

  // Every section fits a 320 px screen.
  await page.setViewportSize({ width: 320, height: 700 })
  for (const button of await page.locator('.staff-nav button').all()) {
    await button.click()
    await page.locator('.staff-content h2').first().waitFor()
    assert.ok(await page.locator('.admin-main').evaluate(main => main.scrollWidth <= main.clientWidth), `${await button.innerText()} overflows at 320 px`)
  }

  // The replacement key is shown once, so nothing but the button may dismiss it.
  await press('Settings')
  await page.getByText('Change username or access key').click()
  await page.getByLabel('Current access key').fill(fixture.password)
  await page.getByLabel('Generate a new access key').check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const key = await dialog.locator('.staff-key').innerText()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  assert.equal(await dialog.locator('.staff-key').innerText(), key)
  assert.ok(await dialog.evaluate(element => element.open), 'Escape must not close the new key')
  await dialog.getByRole('button', { name: 'I saved it, sign in again' }).click()
  await page.getByRole('heading', { name: 'Staff sign-in' }).waitFor()
  const log = await call('/api/admin/audit-log?limit=20', await signIn('owner-two', key.trim()))
  assert.ok(log.some(entry => entry.action === 'account_updated'), 'Replacing a key must be in the activity log')

  await page.evaluate(() => caches.open('old-copy'))
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: /^Trouble signing in/ }).click()])
  await page.getByRole('heading', { name: 'Staff sign-in' }).waitFor()
  assert.deepEqual(await page.evaluate(() => caches.keys()), [], 'The reset clears saved copies')

  assert.deepEqual(errors, [])
  console.log('PASS admin console: every event, road, schedule, Fest Admin, account and publish control works; confirmations, 320 px layout, one-time keys, activity log.')
} finally {
  await browser.close()
  await fixture.close()
}
