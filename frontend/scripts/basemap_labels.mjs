const pitch = Math.PI / 180
const inside = (x, y, [left, top, right, bottom]) =>
  x >= left && y >= top && x <= right && y <= bottom

function areaAnchor(shape) {
  // Use the widest filled span through the middle of the shape. Crossing
  // pairs follow the same even-odd rule as the renderer, including holes.
  const y = (shape.y0 + shape.y1) / 2
  const crossings = shape.paths.flatMap(ring => ring.slice(1).flatMap(([bx, by], i) => {
    const [ax, ay] = ring[i]
    return (ay > y) === (by > y) ? [] : [ax + (bx - ax) * (y - ay) / (by - ay)]
  })).sort((a, b) => a - b)
  let span = 0
  let anchor
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    const width = crossings[i + 1] - crossings[i]
    if (width <= span) continue
    span = width
    anchor = [(crossings[i] + crossings[i + 1]) / 2, y, 0]
  }
  return anchor ? [anchor] : []
}

function lineAnchors(points, width) {
  const candidates = []
  for (let start = 0; start < points.length - 1; start++) {
    const [ax, ay] = points[start]
    for (let end = start + 1; end < points.length; end++) {
      const [bx, by] = points[end]
      const dx = bx - ax, dy = by - ay
      const length = Math.hypot(dx, dy)
      if (length < width) continue
      // Place the label on a nearly straight portion of the actual road.
      if (points.slice(start + 1, end).every(([x, y]) =>
        Math.abs(dx * (y - ay) - dy * (x - ax)) / length < 4)) {
        const angle = Math.atan2(dy, dx) / pitch
        candidates.push([(ax + bx) / 2, (ay + by) / 2, (angle + 270) % 180 - 90])
      }
      break
    }
  }
  return candidates
}

export async function placeBasemapLabels(page, map, z, extent) {
  const candidates = []
  for (const shape of map) {
    const { area, layer, tags: { name, ref, highway } } = shape
    if (area && name && (layer === 'college' || layer === 'building' && z === 18)) {
      candidates.push({ shape, text: name, size: layer === 'college' ? 12 : 10, priority: layer === 'college' ? 0 : 3 })
    }
    if (!area && highway) {
      if (name && z >= 16) candidates.push({ shape, text: name, size: 10, priority: 1 })
      if (ref) candidates.push({ shape, text: ref, size: 9, priority: 2 })
    }
  }
  const widths = await page.evaluate(labels => {
    const ctx = document.createElement('canvas').getContext('2d')
    return labels.map(({ text, size }) => {
      ctx.font = size + 'px CampusMap'
      return ctx.measureText(text).width
    })
  }, candidates.map(({ text, size }) => ({ text, size })))
  const labels = []
  const seen = new Set()
  for (const { shape, text, size, priority, width } of candidates
    .map((label, i) => ({ ...label, width: widths[i] })).sort((a, b) => a.priority - b.priority)) {
    if (seen.has(text) || width > 240) continue
    const anchors = shape.area ? areaAnchor(shape) : lineAnchors(shape.paths[0], width + 12)
    for (const [x, y, angle] of anchors) {
      const cos = Math.abs(Math.cos(angle * pitch)), sin = Math.abs(Math.sin(angle * pitch))
      const halfX = ((width + 6) * cos + (size + 6) * sin) / 2
      const halfY = ((width + 6) * sin + (size + 6) * cos) / 2
      const box = [x - halfX, y - halfY, x + halfX, y + halfY]
      if (!inside(box[0], box[1], extent) || !inside(box[2], box[3], extent)) continue
      if (labels.some(({ box: [left, top, right, bottom] }) =>
        box[0] < right && box[2] > left && box[1] < bottom && box[3] > top)) continue
      labels.push({ text, size, x, y, angle, box, shield: priority === 2 })
      seen.add(text)
      break
    }
  }
  return labels
}
