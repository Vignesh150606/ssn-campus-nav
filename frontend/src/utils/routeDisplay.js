// Display-only route geometry. Nothing here changes routing, distances, ETA or turn
// instructions: those keep using the untouched route and remaining path.
//
// Problem: a route that starts at the user's GPS fix is drawn fix -> nearest node -> road, so a
// person already walking on a footpath 1-3 m beside our road line sees the blue line angle across
// to the road. followUserLine() instead keeps the line parallel to the road at the user's own
// offset (on whichever side they are) and eases back onto the road line before the next vertex.

const M_PER_DEG_LAT = 111194.9
export const FOLLOW_MAX_OFFSET_M = 4 // wider than this the user is not on a parallel footpath
export const FOLLOW_RAMP_M = 8 // distance over which the line eases back onto the road line
export const FOLLOW_BEHIND_M = 12 // user may be this far before the first road vertex
export const FOLLOW_MAX_ACCURACY_M = 20 // ignore very poor GPS fixes

const same = (a, b) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7

/**
 * @param {{lat:number,lng:number}[]} path  route or remaining path
 * @param {[number,number]|null} user       [lat, lng] of the GPS fix
 * @param {{leadIn?: boolean, accuracyM?: number|null}} opts
 *        leadIn: path[0] is the synthetic connector start (the fix itself), drop that first leg
 * @returns {{lat:number,lng:number}[]} points to draw (the original path when not applicable)
 */
export function followUserLine(path, user, { leadIn = false, accuracyM = null } = {}) {
  if (!path || path.length < 2 || !user) return path
  if (accuracyM != null && accuracyM > FOLLOW_MAX_ACCURACY_M) return path
  const road = leadIn ? path.slice(1) : path
  if (road.length < 2) return path

  const [ulat, ulng] = user
  const mLng = M_PER_DEG_LAT * Math.cos(ulat * Math.PI / 180)
  const xy = p => [(p.lng - ulng) * mLng, (p.lat - ulat) * M_PER_DEG_LAT] // user is the origin
  const back = ([x, y]) => ({ lat: ulat + y / M_PER_DEG_LAT, lng: ulng + x / mLng })

  const r0 = xy(road[0])
  const r1 = xy(road[1])
  const dx = r1[0] - r0[0]
  const dy = r1[1] - r0[1]
  const len = Math.hypot(dx, dy)
  if (len < 1) return path
  const ux = dx / len
  const uy = dy / len
  // Position of the user relative to the first road segment (user is the origin)
  const along = -((r0[0]) * ux + (r0[1]) * uy)
  const offX = -r0[0] - along * ux
  const offY = -r0[1] - along * uy
  const offset = Math.hypot(offX, offY)
  if (offset > FOLLOW_MAX_OFFSET_M || along < -FOLLOW_BEHIND_M || along > len) return path

  const out = [{ lat: ulat, lng: ulng }]
  if (along < 0) out.push(back([r0[0] + offX, r0[1] + offY]))
  const easeAt = len - FOLLOW_RAMP_M
  if (easeAt > Math.max(along, 0) + 1) out.push(back([r0[0] + ux * easeAt + offX, r0[1] + uy * easeAt + offY]))
  out.push(road[1], ...road.slice(2))
  return out
}

/** Preview line (full route). Drops the synthetic fix -> node connector when the user is on a parallel path. */
export function previewLine(routePath, user, accuracyM = null) {
  const leadIn = routePath?.[0]?.id === null
  return followUserLine(routePath, user, { leadIn, accuracyM })
}

/** Active-navigation line (remaining path). The first leg is the connector while the match is still on it. */
export function remainingLine(routePath, remainingPath, user, accuracyM = null) {
  const connectorEnd = routePath?.[0]?.id === null ? routePath[1] : null
  const leadIn = !!connectorEnd && same(remainingPath?.[1], connectorEnd)
  return followUserLine(remainingPath, user, { leadIn, accuracyM })
}
