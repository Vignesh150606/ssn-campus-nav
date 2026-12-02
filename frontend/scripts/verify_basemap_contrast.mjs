import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { CATEGORY_META } from '../src/constants.js'

// WCAG 2 contrast ratios for the basemap palette in tools/basemap/style.json.
// The palette must keep the map readable outdoors, so this fails when a target is missed.
const style = JSON.parse(await readFile(new URL('../../tools/basemap/style.json', import.meta.url), 'utf8'))
const colors = style.color
for (const [name, value] of Object.entries(colors)) assert.match(value, /^#[0-9a-f]{6}$/i, 'style.json colour ' + name + ' must be #rrggbb')
const channel = value => (value /= 255) <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
const luminance = hex => {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}
const ratio = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

// The route colours live in MapView.jsx. Fail if they change so this script is updated with them.
const routeLine = '#4285F4'
const previewLine = '#6D28D9'
const routeCasing = '#FFFFFF'
const mapView = await readFile(new URL('../src/components/MapView.jsx', import.meta.url), 'utf8')
for (const literal of [routeLine, previewLine, routeCasing]) {
  assert.ok(mapView.includes("'" + literal + "'"), 'MapView.jsx no longer uses ' + literal + '. Update verify_basemap_contrast.mjs.')
}

const ground = colors.ground
const surfaces = ['ground', 'college', 'green', 'farmland', 'water', 'building',
  'residential', 'parking', 'pitch', 'saltPond']
const failures = []
let checks = 0
function need(label, foreground, background, minimum) {
  checks++
  const value = ratio(foreground, background)
  if (value < minimum) failures.push(label + ': ' + value.toFixed(2) + ':1, needs ' + minimum + ':1')
  return value
}

need('building outline vs ground', colors.buildingEdge, ground, 3)
need('road casing vs ground', colors.roadCasing, ground, 3)
for (const [name, road] of Object.entries(style.roads)) {
  if (road.edge) need(name + ' casing vs ground', road.edge, ground, 3)
}
need('building fill vs ground', colors.building, ground, 1.6)
need('green fill vs ground', colors.green, ground, 1.5)
checks++
const roadBest = Math.max(ratio(colors.road, ground), ratio(colors.roadCasing, ground))
if (roadBest < 2) failures.push('road fill or casing vs ground: ' + roadBest.toFixed(2) + ':1, needs 2:1')
for (const line of ['walkway', 'survey', 'track']) {
  for (const surface of surfaces) need(line + ' line vs ' + surface, colors[line], colors[surface], 3)
}
// The blue route line is separated from the map by its white casing; the purple preview line stands alone.
need('route line vs its white casing', routeLine, routeCasing, 3)
for (const surface of surfaces) need('preview line vs ' + surface, previewLine, colors[surface], 3)

// Known gaps, reported but not asserted. The blue route colour (luminance 0.24) cannot reach 3:1 against fills
// that are already 1.5:1 or more darker than the ground, so the white casing and the pin outline carry them.
const weakest = foreground => surfaces.map(surface => [surface, ratio(foreground, colors[surface])]).sort((a, b) => a[1] - b[1])[0]
const [routeSurface, routeRatio] = weakest(routeLine)
const lowPins = Object.entries(CATEGORY_META)
  .map(([name, meta]) => [name, weakest(meta.color)[1]]).filter(([, value]) => value < 3)
console.log('INFO route line #4285F4 vs weakest surface (' + routeSurface + '): ' + routeRatio.toFixed(2) + ':1 (white casing: ' + ratio(routeLine, routeCasing).toFixed(2) + ':1)')
console.log('INFO ' + lowPins.length + ' of ' + Object.keys(CATEGORY_META).length + ' marker colours are below 3:1 against some fill; markers keep a white outline')

assert.deepEqual(failures, [], 'Basemap contrast targets missed:\n' + failures.join('\n'))
console.log('PASS: ' + checks + ' basemap contrast checks (outlines, casings, fills, walkway, survey, route, preview)')
