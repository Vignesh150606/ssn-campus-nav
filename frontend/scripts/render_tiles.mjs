import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const sources = new URL('../../tools/basemap/', import.meta.url)
const tiles = new URL('../public/tiles/', import.meta.url)
const manifest = new URL('../src/map/campusBasemap.json', import.meta.url)
const style = JSON.parse(await readFile(new URL('style.json', sources), 'utf8'))
const { bounds, minZoom, maxZoom, tileSize, pixelRatio, outlineWidth, casingExtra, color } = style
// tileSize is the layer's size in CSS pixels. Each PNG has tileSize * pixelRatio pixels so phones
// draw one image pixel per device pixel at the same visible zoom.
assert.ok(Number.isInteger(pixelRatio) && pixelRatio >= 1 && pixelRatio <= 3, 'style.json pixelRatio must be 1, 2 or 3')
assert.ok(outlineWidth > 0 && casingExtra >= 0, 'style.json needs outlineWidth and casingExtra')
const imageSize = tileSize * pixelRatio
const [south, west, north, east] = bounds
const features = (await Promise.all(['osm-campus.geojson', 'campus-survey.geojson']
  .map(async name => JSON.parse(await readFile(new URL(name, sources), 'utf8'))))).flatMap(data => data.features)
const maxBytes = 15_000_000
const maxTiles = 2_000
const project = ([lng, lat], z) => {
  const width = tileSize * 2 ** z
  return [(lng + 180) / 360 * width, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * width]
}
const range = Array.from({ length: maxZoom - minZoom + 1 }, (_, i) => minZoom + i)
const counts = range.map(z => {
  const [left, top] = project([west, north], z).map(n => Math.floor(n / tileSize))
  const [right, bottom] = project([east, south], z).map(n => Math.floor(n / tileSize))
  return { z, left, right, top, bottom, count: (right - left + 1) * (bottom - top + 1), bytes: 0 }
})
const count = counts.reduce((sum, row) => sum + row.count, 0)
assert.ok(count > 0 && count <= maxTiles, 'Campus tile count exceeds the budget')
assert.ok(process.argv.slice(2).every(arg => ['--dry-run', '--check'].includes(arg)), 'Unknown render option')
if (process.argv.includes('--dry-run')) {
  console.table(counts.map(({ bytes: _bytes, ...coverage }) => coverage))
  console.log(count + ' planned tiles at ' + imageSize + ' pixels (' + tileSize + ' CSS pixels at ' + pixelRatio + 'x)')
  process.exit(0)
}
const check = process.argv.includes('--check')

function projected(z) {
  return features.map(({ geometry: { type, coordinates }, properties: { layer } }) => {
    const area = type === 'Polygon' || type === 'MultiPolygon'
    const lines = type === 'Polygon' ? coordinates : type === 'MultiPolygon' ? coordinates.flat() : [coordinates]
    const paths = lines.map(line => line.map(point => project(point, z)))
    const points = paths.flat()
    return { area, layer, paths,
      x0: Math.min(...points.map(([x]) => x)), x1: Math.max(...points.map(([x]) => x)),
      y0: Math.min(...points.map(([, y]) => y)), y1: Math.max(...points.map(([, y]) => y)) }
  })
}

function drawTile(z, x, y, map) {
  const px = x * tileSize
  const py = y * tileSize
  const shapes = map.filter(({ x0, x1, y0, y1 }) => x1 >= px - 10 && x0 <= px + tileSize + 10 &&
    y1 >= py - 10 && y0 <= py + tileSize + 10)
  const path = shape => shape.paths.map(line => 'M' + line.map(([a, b]) =>
    (a - px).toFixed(3) + ',' + (b - py).toFixed(3)).join('L') + (shape.area ? 'Z' : '')).join('')
  const output = ['<rect width="' + tileSize + '" height="' + tileSize + '" fill="' + color.ground + '"/>']
  for (const layer of ['farmland', 'college', 'green', 'water', 'building']) {
    if (layer === 'building' && z < 16) continue
    for (const shape of shapes.filter(shape => shape.area && shape.layer === layer)) {
      const stroke = layer === 'building' ? ' stroke="' + color.buildingEdge + '" stroke-width="' + outlineWidth + '"' : ''
      output.push('<path d="' + path(shape) + '" fill="' + color[layer] + '" fill-rule="evenodd"' + stroke + '/>')
    }
  }
  // A faint geographic reference grid also gives remote coverage useful
  // context where the source contains no surveyed features.
  const gridStep = [0.005, 0.003, 0.002, 0.001][z - minZoom]
  const grid = []
  for (let i = Math.floor(west / gridStep) - 3; i <= Math.ceil(east / gridStep) + 3; i++) {
    const [left] = project([i * gridStep, north], z)
    if (left > px && left < px + tileSize) grid.push('M' + (left - px).toFixed(3) + ' 0v' + tileSize)
  }
  for (let i = Math.floor(south / gridStep) - 3; i <= Math.ceil(north / gridStep) + 3; i++) {
    const [, top] = project([west, i * gridStep], z)
    if (top > py && top < py + tileSize) grid.push('M0 ' + (top - py).toFixed(3) + 'h' + tileSize)
  }
  output.push('<path d="' + grid.join('') + '" stroke="' + color.grid + '" opacity=".45" stroke-width=".6"/>')
  const lines = shapes.filter(shape => !shape.area)
  const stroke = (shape, shade, width, dash = '') =>
    '<path d="' + path(shape) + '" fill="none" stroke="' + shade + '" stroke-width="' + width +
    '" stroke-linecap="round" stroke-linejoin="round"' + dash + '/>'
  for (const layer of ['water', 'road', 'mainRoad', 'walkway', 'survey']) {
    if (layer === 'survey' && z < 17) continue
    for (const shape of lines.filter(item => item.layer === layer)) {
      const width = ['road', 'mainRoad'].includes(layer) ? z - 14 + (layer === 'mainRoad' ? 1 : 0) : z < 17 ? 1 : 1.4
      if (['road', 'mainRoad'].includes(layer)) output.push(stroke(shape, color.roadCasing, width + casingExtra))
      output.push(stroke(shape, color[layer], width, layer === 'survey' ? ' stroke-dasharray="3 2"' : ''))
    }
  }
  return '<!doctype html><style>html,body{margin:0;overflow:hidden}</style><svg width="' + imageSize +
    '" height="' + imageSize + '" viewBox="0 0 ' + tileSize + ' ' + tileSize + '" xmlns="http://www.w3.org/2000/svg">' +
    output.join('') + '</svg>'
}

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
  args: ['--disable-background-networking'],
})
const digest = createHash('sha256')
const files = new Set()
let total = 0
try {
  // The SVG viewBox scales the drawing to imageSize at a device scale of 1. A deviceScaleFactor of 2
  // rasterised 2 or 3 of 226 tiles differently on every run (measured), so renders would not repeat.
  const context = await browser.newContext({
    viewport: { width: imageSize, height: imageSize }, deviceScaleFactor: 1, serviceWorkers: 'block', offline: true,
  })
  const page = await context.newPage()
  for (const row of counts) {
    const { z, left, right, top, bottom } = row
    const map = check ? null : projected(z)
    for (let x = left; x <= right; x++) {
      const folder = new URL(z + '/' + x + '/', tiles)
      if (!check) await mkdir(folder, { recursive: true })
      for (let y = top; y <= bottom; y++) {
        const key = z + '/' + x + '/' + y + '.png'
        const file = new URL(key, tiles)
        let image
        if (check) image = await readFile(file)
        else {
          await page.setContent(drawTile(z, x, y, map))
          image = await page.screenshot({ animations: 'disabled' })
        }
        const valid = await page.evaluate(async ({ encoded, size }) => {
          const response = await fetch('data:image/png;base64,' + encoded)
          const bitmap = await createImageBitmap(await response.blob())
          if (bitmap.width !== size || bitmap.height !== size) return false
          const canvas = new OffscreenCanvas(size, size)
          const ctx = canvas.getContext('2d')
          ctx.drawImage(bitmap, 0, 0)
          const pixels = new Uint32Array(ctx.getImageData(0, 0, size, size).data.buffer)
          return pixels.some(pixel => pixel !== pixels[0])
        }, { encoded: image.toString('base64'), size: imageSize })
        assert.ok(valid, key + ' is blank or has incorrect dimensions')
        files.add(fileURLToPath(file))
        digest.update(key).update(image)
        row.bytes += image.length
        total += image.length
        assert.ok(total <= maxBytes, 'Campus tiles exceed 15 MB')
        if (!check) await writeFile(file, image)
      }
    }
  }
} finally {
  await browser.close()
}
const listed = (await readdir(tiles, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
const root = fileURLToPath(tiles)
assert.deepEqual(new Set(listed), files, 'Unexpected basemap tiles under ' + root)
const metadata = { bounds, minZoom, maxZoom, tileSize, pixelRatio, revision: digest.digest('hex').slice(0, 16) }
if (check) assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), metadata, 'Basemap manifest does not match tiles')
else {
  await mkdir(new URL('./', manifest), { recursive: true })
  await writeFile(manifest, JSON.stringify(metadata, null, 2) + '\n')
}
console.table(counts)
console.log(count + ' nonuniform ' + imageSize + ' px PNG tiles (' + tileSize + ' CSS px at ' + pixelRatio + 'x), ' + total + ' bytes total')
