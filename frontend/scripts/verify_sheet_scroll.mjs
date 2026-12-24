// Every bottom sheet is a tall box pushed partly below the screen, so each one
// must still let a finger scroll its last item into the on-screen part.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { CATEGORY_META } from '../src/constants.js'
import { startBudgetServer } from './fixtures/networkBudgetServer.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const locations = JSON.parse(readFileSync(new URL('../public/data/locations.json', import.meta.url), 'utf8'))
const places = Array.isArray(locations) ? locations : locations.locations
const PINS = '.leaflet-marker-icon:not(.user-marker-icon)'
const errors = []
const failures = []
const fixture = await startBudgetServer({ phase: () => 'sheetScroll', record: () => {}, onError: error => errors.push(error) })
let browser

const check = (ok, message) => { if (!ok) failures.push(message) }

// Scrolls the sheet's content to its end and reports how far the lowest piece
// of content still sits below the bottom of the screen.
const overflowAtEnd = (page, selector) => page.locator(selector).evaluate(scroller => {
  scroller.scrollTop = scroller.scrollHeight
  const bottoms = [...scroller.querySelectorAll('*')]
    .map(node => node.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0)
    .map(rect => rect.bottom)
  const limit = Math.min(scroller.getBoundingClientRect().bottom, window.innerHeight)
  const overflow = Math.round(Math.max(...bottoms) - limit)
  scroller.scrollTop = 0
  return overflow
})

const browseState = page => page.locator('.browse-mode .sheet-list').evaluate(list => {
  const box = list.getBoundingClientRect()
  const limit = Math.min(box.bottom, window.innerHeight)
  const cards = [...list.querySelectorAll('.location-card')]
  const sheet = list.closest('.results-sheet')
  return {
    cards: cards.length,
    where: `${sheet.className} sheetTop=${Math.round(sheet.getBoundingClientRect().top)} listTop=${Math.round(box.top)} ` +
      `listHeight=${Math.round(box.height)} firstCardBottom=${Math.round(cards[0]?.getBoundingClientRect().bottom)} limit=${Math.round(limit)}`,
    scrollTop: Math.round(list.scrollTop),
    firstFullyVisible: cards.length > 0 && cards[0].getBoundingClientRect().bottom <= limit + 1,
  }
})

/** In dark mode the light map, not the black page, shows behind a panel's rounded top corners. */
async function checkCorners(page, panel, label) {
  const theme = await page.evaluate(() => {
    const before = document.documentElement.getAttribute('data-theme')
    document.documentElement.setAttribute('data-theme', 'dark')
    return before
  })
  await page.waitForTimeout(500)
  const { top, left, right } = await page.locator(panel).evaluate(sheet => sheet.getBoundingClientRect().toJSON())
  for (const [side, x] of [['left', left], ['right', right - 2]]) {
    const png = await page.screenshot({ clip: { x, y: Math.ceil(top) + 1, width: 2, height: 2 } })
    const brightness = await page.evaluate(async bytes => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')
      context.drawImage(image, 0, 0)
      return Math.max(...context.getImageData(0, 0, 1, 1).data.slice(0, 3))
    }, [...png])
    check(brightness > 100, `${label}: the ${side} panel corner is black (${brightness})`)
  }
  await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme)
}

try {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
    args: ['--proxy-server=' + fixture.origin, '--disable-background-networking'],
  })
  for (const viewport of [{ width: 390, height: 760 }, { width: 375, height: 620 }]) {
    const size = `${viewport.width}x${viewport.height}`
    const context = await browser.newContext({ ...devices['Pixel 5'], viewport, reducedMotion: 'reduce', serviceWorkers: 'block' })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(fixture.origin)
    await page.getByRole('textbox', { name: 'Search campus' }).waitFor()
    await page.locator('.browse-mode .location-card').first().waitFor()
    // The sheet starts at zero height until places load, and a cold browser can
    // take several frames to open it. Tap only once it has reached its place.
    await page.waitForFunction(() => {
      const box = document.querySelector('.browse-mode').getBoundingClientRect()
      const shown = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-h'))
      return box.height > 300 && Math.abs(box.top - (window.innerHeight - shown)) < 2
    })

    await checkCorners(page, '.browse-mode', `${size} browse`)

    for (const [key, { label }] of Object.entries(CATEGORY_META)) {
      const expected = places.filter(place => (place.category === 'food' ? 'dining' : place.category) === key).length
      // Leave the list scrolled so the next category has to start from the top.
      await page.locator('.browse-mode .sheet-list').evaluate(list => { list.scrollTop = list.scrollHeight })
      await page.locator('.chip-row .chip', { hasText: label }).click()
      await page.waitForTimeout(250)
      const state = await browseState(page)
      check(state.cards === expected, `${size} ${label}: ${state.cards} places listed, expected ${expected}`)
      const pins = await page.locator(PINS).count()
      check(pins === expected, `${size} ${label}: ${pins} pins on the map, expected ${expected}`)
      if (!expected) continue
      check(state.scrollTop === 0, `${size} ${label}: list opens scrolled to ${state.scrollTop}px`)
      check(state.firstFullyVisible, `${size} ${label}: no place is visible after tapping the category (${state.where})`)
      const overflow = await overflowAtEnd(page, '.browse-mode .sheet-list')
      check(overflow <= 1, `${size} ${label}: last place stays ${overflow}px below the screen`)
    }

    // A real finger swipe has to reach the last card too.
    await page.locator('.chip-row .chip', { hasText: CATEGORY_META.academic.label }).click()
    await page.waitForTimeout(250)
    const list = page.locator('.browse-mode .sheet-list')
    const box = await list.boundingBox()
    const cdp = await context.newCDPSession(page)
    const x = box.x + box.width / 2
    const from = viewport.height - 12
    for (let swipe = 0; swipe < 8; swipe++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
      for (let step = 1; step <= 8; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from - step * 18 }] })
        await page.waitForTimeout(16)
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(350)
    }
    const lastBottom = await list.locator('.location-card').last().evaluate(card => card.getBoundingClientRect().bottom)
    check(lastBottom <= viewport.height + 1, `${size} swipe: last academic block stays ${Math.round(lastBottom - viewport.height)}px below the screen`)

    // Search, directions and "All" show every pin again.
    await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
    await page.locator('.sheet-title', { hasText: '"CSE"' }).waitFor() // results arrive after a short pause
    const searchPins = await page.locator(PINS).count()
    check(searchPins === places.length, `${size} search: ${searchPins} of ${places.length} pins while searching`)
    await page.getByRole('textbox', { name: 'Search campus' }).fill('')
    await page.locator('.chip-row .chip', { hasText: 'All' }).click()
    check(await page.locator(PINS).count() === places.length, `${size} All: not every pin came back`)
    await page.locator('.chip-row .chip', { hasText: CATEGORY_META.library.label }).click()
    await page.getByRole('textbox', { name: 'Search campus' }).fill('CSE')
    await page.locator('.location-card').filter({ hasText: 'CSE' }).first().getByRole('button', { name: 'Directions' }).click()
    await checkCorners(page, '.preview-mode', `${size} directions`)
    await page.getByRole('button', { name: 'Show route details' }).click()
    await page.locator('.preview-mode.tier-half .nav-sheet-scroll').waitFor()
    await page.waitForTimeout(500)
    const preview = await overflowAtEnd(page, '.preview-mode .nav-sheet-scroll')
    check(preview <= 1, `${size} route details: last control stays ${preview}px below the screen`)

    await page.getByRole('button', { name: 'Collapse route details' }).click()
    await page.locator('.preview-collapsed-start-btn').click()
    const grip = page.getByRole('button', { name: 'Drag or tap to resize navigation details' })
    await grip.click()
    await page.locator('.nav-bottom-sheet.tier-half .nav-sheet-scroll').waitFor()
    await page.waitForTimeout(500)
    const navigation = await overflowAtEnd(page, '.nav-bottom-sheet .nav-sheet-scroll')
    check(navigation <= 1, `${size} navigation details: last control stays ${navigation}px below the screen`)
    await page.getByRole('button', { name: 'Exit navigation' }).click()
    await context.setOffline(true)
    for (const [query, name] of [['Biomedical Engineering', 'BME Block'], ['Chemical Engineering', 'Chemical Block']]) {
      await page.getByRole('textbox', { name: 'Search campus' }).fill(query)
      const result = page.locator('.location-card').filter({ has: page.getByText(name, { exact: true }) })
      await result.getByRole('button', { name: 'Directions', exact: true }).click()
      await page.getByRole('heading', { name, exact: true }).waitFor()
      await page.getByRole('button', { name: 'Start Navigation', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Close route preview' }).click()
    }
    await context.close()
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(failures, [])
  console.log('Sheet scroll: every category lists its places and all three sheets scroll to the end')
} finally {
  await browser?.close()
  await fixture.close()
}
