import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import sharp from 'sharp'
import { eventId, eventName, startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

// 1. Every photo listed in the committed manifest must be a real, small WebP.
const manifest = JSON.parse(await read('../src/data/eventPosters.json'))
assert.equal(manifest.schema, 'event-posters-v1')
for (const [id, images] of Object.entries(manifest.events)) {
  assert.match(id, /^[a-z0-9-]+$/, id)
  assert.ok(Array.isArray(images) && images.length >= 1 && images.length <= 11, id + ' needs 1 to 11 images')
  assert.equal(new Set(images.map(image => image.file)).size, images.length, id + ' lists a file twice')
  for (const { file, alt } of images) {
    assert.match(file, new RegExp(`^/posters/${id}-\\d{1,2}\\.webp$`))
    assert.ok(typeof alt === 'string' && alt.trim(), file + ' needs alt text')
    const bytes = await readFile(new URL('../public' + file, import.meta.url))
    const image = await sharp(bytes).metadata()
    assert.equal(image.format, 'webp', file)
    assert.ok(bytes.length <= 210_000 && Math.max(image.width, image.height) <= 1600, file + ' is too large')
  }
}

// 2. Browser behaviour, with fixture entries swapped into the built manifest.
const photo = number => ({ file: `/posters/${eventId}-${number}.webp`, alt: 'Fixture poster ' + number })
const missingId = 'instincts-26-day-3-dj-night'
const missing = { file: `/posters/${missingId}-1.webp`, alt: 'Missing fixture poster' }
const fixtureEvents = { [eventId]: [photo(1), photo(2)], [missingId]: [missing] }

const assets = new URL('../.cloudflare/output/v1/workers/default/assets/assets/', import.meta.url)
const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const requests = []
const workerRequests = []
const fixture = await startBudgetServer({ phase: () => 'staticPosters', onError: error => errors.push(error), record: (row, type) => {
  requests.push(row.path)
  if (type === 'worker') workerRequests.push(row.path)
} })
let browser
try {
  for (const [index, number] of [1, 2].entries()) {
    const bytes = await sharp({ create: { width: 90, height: 120, channels: 3, background: index ? '#7a4b2b' : '#2b4b7a' } }).webp().toBuffer()
    fixture.overrideStaticAsset(photo(number).file, bytes)
  }
  const marker = /(schema:\s*[`"']event-posters-v1[`"'],\s*events:)/
  const bundles = []
  for (const file of (await readdir(assets)).filter(name => name.endsWith('.js'))) {
    const source = await readFile(new URL(file, assets), 'utf8')
    if (marker.test(source)) bundles.push([file, source])
  }
  assert.ok(bundles.length >= 1, 'The built app must contain the event poster manifest')
  for (const [file, source] of bundles) {
    fixture.overrideStaticAsset('/assets/' + file, source.replace(marker, '$1' + JSON.stringify(fixtureEvents) + ',unused:'))
  }
  // Old D1 and pasted third-party image addresses must never reach a visitor.
  await fixture.setStoredEventImages(fixture.origin + '/media/stored-poster', ['https://images.invalid/stored-photo.jpg'])

  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
  const context = await browser.newContext({ ...devices['iPhone SE'], viewport: { width: 360, height: 640 }, reducedMotion: 'reduce' })
  const external = []
  context.on('request', request => {
    const url = new URL(request.url())
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== fixture.origin) external.push(url.origin)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  await page.goto(fixture.origin)
  await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  assert.equal(requests.filter(path => path.startsWith('/posters/')).length, 0, 'Posters must not load before an event opens')

  const banner = page.locator('.event-banner.has-poster').getByRole('img', { name: 'Fixture poster 1' })
  const gallery = page.locator('.event-photo-item')
  const loaded = () => page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.event-photo-item img')]
    return images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0)
  })
  async function showsPosters() {
    await page.getByRole('heading', { name: eventName }).waitFor()
    await banner.waitFor()
    await gallery.last().scrollIntoViewIfNeeded()
    await loaded()
    assert.equal(await gallery.count(), 2)
    assert.equal(await page.locator('.event-qr-img').count(), 0)
    await page.getByRole('button', { name: /Share Event Link/ }).waitFor()
  }

  await page.goto(fixture.origin + '/event/' + eventId)
  await showsPosters()
  await page.getByRole('button', { name: 'Open Fixture poster 2' }).click()
  const enlarged = page.locator('.photo-lightbox img')
  await enlarged.waitFor()
  assert.equal(new URL(await enlarged.getAttribute('src'), fixture.origin).pathname, photo(2).file)
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await enlarged.waitFor({ state: 'hidden' })
  await page.waitForFunction(async files => (await Promise.all(files.map(file => caches.match(file)))).every(Boolean), [photo(1).file, photo(2).file])
  await page.reload()
  await showsPosters()
  await context.setOffline(true)
  await page.reload()
  await showsPosters()
  await context.setOffline(false)

  const response = page.waitForResponse(item => new URL(item.url()).pathname === missing.file)
  await page.goto(fixture.origin + '/event/' + missingId)
  await page.getByRole('heading', { name: 'DJ Night' }).waitFor()
  assert.match((await response).headers()['content-type'], /^text\/html/)
  await page.waitForFunction(file => ![...document.images].some(image => image.src.endsWith(file)), missing.file)
  assert.equal(await page.locator('.event-banner.has-poster').count(), 0, 'A missing poster must leave the plain banner')
  assert.equal(await gallery.count(), 0)
  assert.equal(await page.evaluate(async file => Boolean(await caches.match(file)), missing.file), false)

  assert.deepEqual(workerRequests, [], 'Visitor event pages must make no Worker calls')
  assert.equal(requests.filter(path => path.startsWith('/media/')).length, 0)
  assert.deepEqual(external, [])

  // Admins keep the printable QR download and see the file name to use.
  await page.goto(fixture.origin + '/admin')
  await page.getByRole('textbox', { name: 'Username' }).fill('owner')
  await page.getByLabel('Access key').fill(fixture.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const sections = page.getByRole('navigation', { name: 'Admin sections' })
  await sections.waitFor()
  await page.locator('.staff-more', { hasText: eventId }).locator('summary').click()
  await page.getByText(`/posters/${eventId}-1.webp`, { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /Manage Posters/ }).count(), 0)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'QR ↓' }).first().click()
  assert.match((await download).suggestedFilename(), /-qr\.svg$/)
  await page.getByRole('button', { name: 'Add Event', exact: true }).click()
  await page.getByText('Registration link (URL)', { exact: true }).waitFor()
  assert.equal(await page.getByText(/Event poster image URL|Event photos \(up to/).count(), 0)
  for (const dashboard of ['../src/pages/AdminDashboard.jsx', '../src/pages/FestAdminDashboard.jsx']) {
    assert.doesNotMatch(await read(dashboard), /Event poster image URL|Event photos \(up to|PosterManager/)
  }
  assert.deepEqual(errors, [])
  console.log('PASS: static posters load on demand and offline, missing files stay hidden, stored image addresses are ignored, no visitor QR or Worker calls, admin QR download kept.')
} finally {
  await browser?.close()
  await fixture.close()
}
