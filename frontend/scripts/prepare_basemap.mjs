import { readFile, writeFile } from 'node:fs/promises'

const inputs = new URL('../../tools/basemap/', import.meta.url)
const osm = JSON.parse(await readFile(new URL('osm-campus.overpass.json', inputs), 'utf8'))
const same = (a, b) => a[0] === b[0] && a[1] === b[1]
const coordinates = nodes => nodes.map(({ lon, lat }) => {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error('Incomplete OSM geometry')
  return [lon, lat]
})

function kind(tags) {
  if (tags.building) return 'building'
  if (tags.water || tags.natural === 'water' || tags.waterway) return 'water'
  if (tags.highway) {
    if (/^(footway|path|pedestrian|steps|track|cycleway)$/.test(tags.highway)) return 'walkway'
    return /^(primary|secondary|tertiary|trunk)(_link)?$/.test(tags.highway) ? 'mainRoad' : 'road'
  }
  if (['farmland', 'farmyard', 'orchard', 'meadow'].includes(tags.landuse)) return 'farmland'
  if (tags.natural || tags.leisure || ['forest', 'grass', 'recreation_ground'].includes(tags.landuse)) return 'green'
  if (['college', 'school', 'university'].includes(tags.amenity)) return 'college'
  return tags.landuse || tags.amenity === 'parking' ? 'college' : undefined
}

function rings(parts) {
  const pending = parts.map(part => coordinates(part.geometry))
  const result = []
  while (pending.length) {
    const ring = pending.shift()
    while (!same(ring[0], ring.at(-1))) {
      const next = pending.findIndex(part => same(part[0], ring.at(-1)) || same(part.at(-1), ring.at(-1)))
      if (next === -1) throw new Error('OSM multipolygon ring does not close')
      const [part] = pending.splice(next, 1)
      if (!same(part[0], ring.at(-1))) part.reverse()
      ring.push(...part.slice(1))
    }
    result.push(ring)
  }
  return result
}

function contains(ring, [x, y]) {
  let inside = false
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1]
    const [bx, by] = ring[i]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
  }
  return inside
}

const mapTags = ['highway', 'access', 'footway', 'landuse', 'leisure', 'amenity', 'name', 'ref']
const feature = (id, layer, type, points, tags = {}) => ({
  type: 'Feature', id,
  properties: { layer, ...Object.fromEntries(mapTags.filter(key => tags[key]).map(key => [key, tags[key]])) },
  geometry: { type, coordinates: points },
})
const members = new Set(osm.elements.filter(item => item.tags?.type === 'multipolygon')
  .flatMap(item => item.members.map(member => member.ref)))
const features = []
for (const item of osm.elements) {
  const layer = kind(item.tags || {})
  if (!layer) continue
  const id = item.type + '/' + item.id
  if (item.type === 'relation' && item.tags.type === 'multipolygon') {
    const polygons = rings(item.members.filter(member => member.role === 'outer')).map(ring => [ring])
    for (const hole of rings(item.members.filter(member => member.role === 'inner'))) {
      const polygon = polygons.find(([outer]) => contains(outer, hole[0]))
      if (!polygon) throw new Error('OSM multipolygon hole has no outer ring: ' + id)
      polygon.push(hole)
    }
    if (polygons.length) features.push(feature(id, layer, 'MultiPolygon', polygons, item.tags))
  } else if (item.type === 'way' && item.geometry && !members.has(item.id)) {
    const points = coordinates(item.geometry)
    const closed = points.length >= 4 && same(points[0], points.at(-1))
    const area = closed && !item.tags.highway && !item.tags.waterway
    if (points.length >= 2) features.push(feature(id, layer, area ? 'Polygon' : 'LineString', area ? [points] : points, item.tags))
  }
}

const xml = await readFile(new URL('../../backend/data/raw/cseitroad.kml', import.meta.url), 'utf8')
const survey = [...xml.matchAll(/<LineString>\s*[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/LineString>/g)]
  .map((match, index) => {
    const points = match[1].trim().split(/\s+/).map(tuple => tuple.split(',').slice(0, 2).map(Number))
    if (points.length < 2 || points.flat().some(point => !Number.isFinite(point))) throw new Error('Invalid campus survey')
    return feature('survey/' + (index + 1), 'survey', 'LineString', points)
  })
if (!features.length || !survey.length) throw new Error('Basemap needs both feature and survey layers')
for (const [name, records] of [['osm-campus.geojson', features], ['campus-survey.geojson', survey]]) {
  const json = '{"type":"FeatureCollection","features":[\n' + records.map(record => JSON.stringify(record)).join(',\n') + '\n]}\n'
  await writeFile(new URL(name, inputs), json)
  console.log(name + ': ' + records.length + ' features')
}
