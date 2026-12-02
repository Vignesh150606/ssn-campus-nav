import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { placeBasemapLabels } from './basemap_labels.mjs'

const sources = new URL('../../tools/basemap/', import.meta.url)
const tiles = new URL('../public/tiles/', import.meta.url)
const manifest = new URL('../src/map/campusBasemap.json', import.meta.url)
const style = JSON.parse(await readFile(new URL('style.json', sources), 'utf8'))
const { bounds, minZoom, maxZoom, tileSize, pixelRatio, outlineWidth, color, roads } = style
// tileSize is the layer's size in CSS pixels. Each PNG has tileSize * pixelRatio pixels so phones
// draw one image pixel per device pixel at the same visible zoom.
assert.ok(Number.isInteger(pixelRatio) && pixelRatio >= 1 && pixelRatio <= 3, 'style.json pixelRatio must be 1, 2 or 3')
assert.ok(outlineWidth > 0, 'style.json needs outlineWidth')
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

async function writeAsset(file, bytes) {
  const existing = await readFile(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing?.equals(bytes)) return
  const temporary = new URL(file.href + '.' + process.pid + '.tmp')
  await writeFile(temporary, bytes)
  try {
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function compressTile(image) {
  const palette = await sharp(image).png({
    palette: true, colours: 256, quality: 100, dither: 0, effort: 5, compressionLevel: 9,
  }).toBuffer()
  const [before, after] = await Promise.all([image, palette].map(bytes =>
    sharp(bytes).removeAlpha().raw().toBuffer()))
  let changedEdges = 0
  for (let i = 0; i < before.length; i += 3) {
    const error = Math.max(Math.abs(before[i] - after[i]), Math.abs(before[i + 1] - after[i + 1]),
      Math.abs(before[i + 2] - after[i + 2]))
    // Keep complex tiles lossless if palette conversion visibly shifts
    // local detail or changes more than 0.2% of pixels by over 8 levels.
    if (error > 32 || (error > 8 && ++changedEdges > imageSize ** 2 * 0.002)) {
      return sharp(image).png({ adaptiveFiltering: true, compressionLevel: 9 }).toBuffer()
    }
  }
  return palette.length < image.length ? palette : image
}

function projected(z) {
  return features.map(({ geometry: { type, coordinates }, properties: tags }) => {
    const area = type === 'Polygon' || type === 'MultiPolygon'
    const lines = type === 'Polygon' ? coordinates : type === 'MultiPolygon' ? coordinates.flat() : [coordinates]
    const paths = lines.map(line => line.map(point => project(point, z)))
    const points = paths.flat()
    return { area, layer: tags.layer, tags, paths,
      x0: Math.min(...points.map(([x]) => x)), x1: Math.max(...points.map(([x]) => x)),
      y0: Math.min(...points.map(([, y]) => y)), y1: Math.max(...points.map(([, y]) => y)) }
  })
}

const areaStyles = {
  residential: ['residential', '#b9b9b9', 0.5],
  farmland: ['farmland'],
  college: ['college', '#b2b2a0', 0.3],
  parking: ['parking', '#aaaaaa', 0.3],
  salt_pond: ['saltPond'],
  green: ['green'],
  pitch: ['pitch', '#63aa8e', 0.5],
  water: ['water'],
  building: ['building', color.buildingEdge, outlineWidth],
}
const areaKind = ({ layer, tags }) => layer === 'building' || layer === 'water' ? layer
  : tags.landuse === 'residential' || tags.landuse === 'salt_pond' ? tags.landuse
    : tags.leisure === 'pitch' ? 'pitch' : tags.amenity === 'parking' ? 'parking' : layer
const xml = value => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])

function drawTile(z, x, y, map, labels) {
  const px = x * tileSize
  const py = y * tileSize
  const overlaps = ([left, top, right, bottom], margin = 0) => right >= px - margin &&
    left <= px + tileSize + margin && bottom >= py - margin && top <= py + tileSize + margin
  const shapes = map.filter(({ x0, x1, y0, y1 }) => overlaps([x0, y0, x1, y1], 16))
  const path = shape => shape.paths.map(line => 'M' + line.map(([a, b]) =>
    (a - px).toFixed(3) + ',' + (b - py).toFixed(3)).join('L') + (shape.area ? 'Z' : '')).join('')
  const output = ['<rect width="' + tileSize + '" height="' + tileSize + '" fill="' + color.ground + '"/>']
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
  for (const [kind, [fill, edge, width]] of Object.entries(areaStyles)) {
    const outline = edge ? ' stroke="' + edge + '" stroke-width="' + width + '"' : ''
    for (const shape of shapes.filter(shape => shape.area && areaKind(shape) === kind)) {
      output.push('<path d="' + path(shape) + '" fill="' + color[fill] + '" fill-rule="evenodd"' + outline + '/>')
    }
  }
  output.push('<path d="' + grid.join('') + '" stroke="' + color.grid + '" opacity=".28" stroke-width=".6"/>')
  const lines = shapes.filter(shape => !shape.area)
  const stroke = (shape, shade, width, dash = '') =>
    '<path d="' + path(shape) + '" fill="none" stroke="' + shade + '" stroke-width="' + width +
    '" stroke-linecap="round" stroke-linejoin="round"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>'
  for (const shape of lines.filter(item => item.layer === 'walkway')) {
    const track = shape.tags.highway === 'track'
    const width = z < 17 ? 1 : track ? 1.5 : 1.25
    output.push(stroke(shape, color.road, width + 1))
    output.push(stroke(shape, track ? color.track : color.walkway, width, track ? '4 2' : '1 3'))
  }
  for (const [kind, road] of Object.entries(roads)) {
    const matching = lines.filter(shape => shape.tags.highway === kind)
    const width = road.widths[z - minZoom]
    // Draw casings for the whole road class first so adjoining segments
    // of that class join without a dark line through the middle.
    for (const shape of matching) output.push(stroke(shape, road.edge || color.roadCasing, width))
    for (const shape of matching) {
      output.push(stroke(shape, road.fill || color.road, width - road.casing * 2))
      if (shape.tags.access === 'private' && z >= 17) {
        output.push(stroke(shape, color.privateRoadMarking, 0.85, '2 2'))
      }
    }
  }
  if (z >= 17) for (const shape of lines.filter(item => item.layer === 'survey')) {
    output.push(stroke(shape, color.survey, 1.1, '3 2'))
  }
  for (const { text, x: lx, y: ly, angle, size, box, shield } of labels) {
    if (!overlaps(box)) continue
    output.push('<text transform="translate(' + (lx - px).toFixed(3) + ' ' + (ly - py).toFixed(3) +
      ') rotate(' + angle.toFixed(2) + ')" text-anchor="middle" dominant-baseline="central" font-family="CampusMap" font-size="' +
      size + '" fill="' + (shield ? '#503000' : '#35322e') +
      '" stroke="#fff" stroke-width="2" stroke-linejoin="round" paint-order="stroke">' + xml(text) + '</text>')
  }
  return '<svg width="' + imageSize +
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
  if (!check) {
    const font = await readFile(new URL('../public/fonts/inter.woff2', import.meta.url))
    await page.setContent('<!doctype html><style>html,body{margin:0;overflow:hidden}' +
      '@font-face{font-family:CampusMap;src:url(data:font/woff2;base64,' + font.toString('base64') + ') format("woff2")}</style>')
    assert.ok(await page.evaluate(async () => (await document.fonts.load('12px CampusMap')).length > 0),
      'The local basemap font failed to load')
  }
  for (const row of counts) {
    const { z, left, right, top, bottom } = row
    const map = check ? null : projected(z)
    const extent = [...project([west, north], z), ...project([east, south], z)]
    const labels = check ? [] : await placeBasemapLabels(page, map, z, extent)
    if (!check) console.log('z' + z + ' labels: ' + labels.map(({ text }) => text).join(' | '))
    for (let x = left; x <= right; x++) {
      const folder = new URL(z + '/' + x + '/', tiles)
      if (!check) await mkdir(folder, { recursive: true })
      for (let y = top; y <= bottom; y++) {
        const key = z + '/' + x + '/' + y + '.png'
        const file = new URL(key, tiles)
        let image
        if (check) image = await readFile(file)
        else {
          await page.evaluate(svg => { document.body.innerHTML = svg }, drawTile(z, x, y, map, labels))
          image = await compressTile(await page.screenshot({ animations: 'disabled' }))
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
        if (!check) await writeAsset(file, image)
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
  await writeAsset(manifest, Buffer.from(JSON.stringify(metadata, null, 2) + '\n'))
}
console.table(counts)
console.log(count + ' nonuniform ' + imageSize + ' px PNG tiles (' + tileSize + ' CSS px at ' + pixelRatio + 'x), ' + total + ' bytes total')
