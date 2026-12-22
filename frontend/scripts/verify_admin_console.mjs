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
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' })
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

  // Cancelling, or leaving the required note empty, must not change anything.
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await row.getByRole('button', { name: 'Request changes' }).click()
  await dialog.getByRole('button', { name: 'Request changes' }).click()
  assert.ok(await dialog.isVisible(), 'A change request needs a note')
  assert.deepEqual(writes, [])
  await dialog.getByRole('textbox').fill('Add the room number')
  await dialog.getByRole('button', { name: 'Request changes' }).click()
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

  // Delete works once confirmed.
  await page.getByRole('button', { name: /^Events/ }).click()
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

  // Every section fits a 320 px screen.
  await page.setViewportSize({ width: 320, height: 700 })
  for (const button of await page.locator('.staff-nav button').all()) {
    await button.click()
    await page.locator('.staff-content h2').first().waitFor()
    assert.ok(await page.locator('.admin-main').evaluate(main => main.scrollWidth <= main.clientWidth), `${await button.innerText()} overflows at 320 px`)
  }

  // The replacement key is shown once, so nothing but the button may dismiss it.
  await page.getByRole('button', { name: 'Account Settings', exact: true }).click()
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
  const log = await call('/api/admin/audit-log?limit=20', await signIn('owner', key.trim()))
  assert.ok(log.some(entry => entry.action === 'account_updated'), 'Replacing a key must be in the activity log')

  assert.deepEqual(errors, [])
  console.log('PASS admin console: confirmations, review notes, closure warning, 320 px layout, one-time key, activity log.')
} finally {
  await browser.close()
  await fixture.close()
}
