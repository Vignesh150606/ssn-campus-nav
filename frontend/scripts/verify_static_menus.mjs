import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import sharp from 'sharp'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const assets = new URL('../.cloudflare/output/v1/workers/default/assets/assets/', import.meta.url)
const manifestFile = new URL('../src/data/foodMenus.json', import.meta.url)
const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
const allowed = new Set(['food-aswins', 'main-canteen', 'food-metro', 'food-pr', 'food-rishabhs', 'food-snowcube'])
for (const [venue, { file, date, alt }] of Object.entries(manifest)) {
  assert.ok(allowed.has(venue))
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(file, `/menus/${venue}-${date}.webp`)
  assert.ok(alt.trim())
  const bytes = await readFile(new URL('../public' + file, import.meta.url))
  const image = await sharp(bytes).metadata()
  assert.equal(image.format, 'webp')
  assert.ok(bytes.length <= 210_000 && Math.max(image.width, image.height) <= 1600)
}

// Serve fixture records in the built manifest module without putting test menus in public/.
const menuPhoto = { file: '/menus/main-canteen-2026-11-01.webp', date: '2026-11-01', alt: 'Test photo of the Main Canteen menu' }
const broken = { file: '/menus/food-rishabhs-2026-11-01.webp', date: '2026-11-01', alt: 'Missing test menu photo' }
const js = (await readdir(assets)).filter(file => file.endsWith('.js'))
const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const errors = []
const workerRequests = []
const requests = []
const fixture = await startBudgetServer({ phase: () => 'staticMenu', onError: error => errors.push(error), record: (row, type) => {
  requests.push(row.path)
  if (type === 'worker') workerRequests.push(row.path)
} })
let browser
try {
  const photograph = await sharp({ create: { width: 48, height: 64, channels: 3, background: '#395677' } }).webp().toBuffer()
  fixture.overrideStaticAsset(menuPhoto.file, photograph)
  // Locate the bundled manifest from the menu card's indexed lookup. Apply
  // fixture entries to that shared object before the browser renders any cards.
  const sources = await Promise.all(js.map(async file => [file, await readFile(new URL(file, assets), 'utf8')]))
  const fixtureEntries = { 'main-canteen': menuPhoto, 'food-rishabhs': broken }
  const [shared, source] = sources.find(([, text]) => text.includes('Menu (photo from ')) ?? []
  assert.ok(shared, 'The built menu card must exist')
  const usage = /function [\w$]+\(\{venueId:([\w$]+),compact:[^}]+}\)\{(?:const|let|var) [\w$]+=([\w$]+)\[\1\]/
  const matched = source.match(usage)
  assert.ok(matched, 'Locate the bundled static menu manifest for fixture injection')
  const manifestBinding = matched[2]
  fixture.overrideStaticAsset('/assets/' + shared, source + '\ndelete ' + manifestBinding + '["food-snowcube"]; Object.assign(' + manifestBinding + ', ' + JSON.stringify(fixtureEntries) + ');')

  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome', args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'] })
  const context = await browser.newContext({ ...devices['iPhone SE'], viewport: { width: 360, height: 540 }, reducedMotion: 'reduce' })
  const external = []
  context.on('request', request => {
    const url = new URL(request.url())
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== fixture.origin) external.push(url.origin)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const search = page.getByRole('textbox', { name: 'Search campus' })
  const navigation = page.getByRole('button', { name: 'Start Navigation', exact: true }).first()
  const photo = page.getByRole('button', { name: /Menu \(photo from 1 Nov 2026\), enlarge/ })
  await page.goto(fixture.origin)
  await search.waitFor()
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  assert.equal(requests.filter(path => path.startsWith('/menus/')).length, 0)

  await search.fill('Main Canteen')
  await page.locator('.location-card').filter({ hasText: 'Main Canteen' }).first().click()
  await photo.waitFor()
  await photo.scrollIntoViewIfNeeded()
  const frame = await photo.boundingBox()
  const start = await navigation.boundingBox()
  assert.ok(frame.y + frame.height <= 540 && start.y + start.height <= 540, 'Menu thumbnail and Start Navigation must fit a compact phone')
  await page.waitForFunction(async path => Boolean(await caches.match(path)), menuPhoto.file)
  await photo.click()
  await page.getByRole('dialog').waitFor()
  const enlarged = await page.locator('dialog img').boundingBox()
  assert.ok(enlarged.width > frame.height, 'The enlarged menu must be wider than the thumbnail')
  await page.goBack()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await navigation.waitFor()

  await page.goto(fixture.origin + '/location/main-canteen?view=map')
  await page.locator('.leaflet-marker-icon[title="Main Canteen"]').click()
  await photo.waitFor()
  await navigation.waitFor()

  await page.goto(fixture.origin + '/help')
  const ask = page.getByRole('textbox', { name: 'Ask a campus question' })
  const send = page.getByRole('button', { name: 'Send', exact: true })
  await ask.fill('main canteen timings and menu')
  await send.click()
  await page.getByText(/does not have verified opening hours/).waitFor()
  await photo.waitFor()
  await ask.fill('main canteen menu')
  await send.click()
  await photo.nth(1).waitFor()
  await context.setOffline(true)
  await page.reload()
  await photo.nth(1).click()
  await page.getByRole('dialog').waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 1, 'Only the selected menu card should open its dialog')
  await page.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth > 0)
  await page.getByRole('button', { name: 'Close menu' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await context.setOffline(false)

  await page.goto(fixture.origin)
  await search.fill('Rishabh')
  const missingResponse = page.waitForResponse(response => new URL(response.url()).pathname === broken.file)
  await page.locator('.location-card').filter({ hasText: 'Rishabh' }).first().click()
  await navigation.waitFor()
  assert.match((await missingResponse).headers()['content-type'], /^text\/html/)
  await page.waitForFunction(path => ![...document.images].some(img => img.src.endsWith(path)), broken.file)
  assert.equal(await page.evaluate(async path => Boolean(await caches.match(path)), broken.file), false)
  await page.goto(fixture.origin)
  await search.fill('Snow Cube')
  await page.locator('.location-card').filter({ hasText: 'Snow Cube' }).first().click()
  await navigation.waitFor()
  assert.equal(await page.getByRole('button', { name: /Menu \(photo from/ }).count(), 0)
  assert.deepEqual(workerRequests, [])
  assert.deepEqual(external, [])
  await page.goto(fixture.origin + '/admin')
  await page.getByRole('textbox', { name: 'Username' }).fill('owner')
  await page.getByLabel('Access key').fill(fixture.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('navigation', { name: 'Admin sections' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Menus', exact: true }).count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS: deferred menu photos, map and search previews, Back, chat photo offline, missing images, hidden admin tab, zero visitor Worker calls.')
} finally {
  await browser?.close()
  await fixture.close()
}
