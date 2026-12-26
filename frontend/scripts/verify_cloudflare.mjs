import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/index.js'
import { digest, newKey } from '../worker/auth.js'
import { validateSnapshot } from './export_snapshot.mjs'

const sqlite = new DatabaseSync(':memory:')
sqlite.exec(readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'))
const DB = {
  prepare(sql) {
    const prepared = sqlite.prepare(sql)
    const bind = (...params) => ({
      first: () => prepared.get(...params) ?? null,
      all: () => ({ results: prepared.all(...params) }),
      run: () => {
        const result = prepared.run(...params)
        return { results: [], meta: { changes: result.changes } }
      },
    })
    return { ...bind(), bind: (...args) => bind(...args.map(x => x instanceof ArrayBuffer ? new Uint8Array(x) : x)) }
  },
  batch(statements) {
    sqlite.exec('BEGIN')
    try {
      const results = statements.map(statement => ({
        ...statement.all(), meta: { changes: sqlite.prepare('SELECT changes() AS n').get().n },
      }))
      sqlite.exec('COMMIT')
      return results
    } catch (err) { sqlite.exec('ROLLBACK'); throw err }
  },
}

const password = newKey()
sqlite.prepare('INSERT INTO admins (id,username,role,key_hash) VALUES (?,?,?,?)')
  .run('test-admin', 'owner', 'superadmin', await digest(password))
const env = { DB, ASSETS: { fetch: () => new Response('static') }, ANALYTICS_ENABLED: 'true' }
const origin = 'https://campus.test'
const ctx = { waitUntil() {} }
async function call(path, { method = 'GET', token, input, status = 200 } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const payload = input instanceof FormData ? input : input ? JSON.stringify(input) : undefined
  if (input && !(input instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await worker.fetch(new Request(origin + path, { method, headers, body: payload }), env, ctx)
  const isJSON = response.headers.get('Content-Type')?.includes('application/json')
  const data = isJSON ? await response.json() : response
  assert.equal(response.status, status, `${method} ${path}: ${isJSON ? JSON.stringify(data) : response.status}`)
  return data
}
async function public404(path) {
  const response = await worker.fetch(new Request(origin + path), env, ctx)
  assert.equal(response.status, 404, path)
  return { body: await response.text(), headers: [...response.headers] }
}
const login = async (username, password) => (await call('/api/admin/login', { method: 'POST', input: { username, password } })).access_token
const owner = await login('owner', password)
const initial = await call('/snapshots/campus.json')
assert.deepEqual(initial.schedule.data, [])
assert.equal(initial.menus.meta.future_complete, true)
assert.ok(initial.closures.data.length > 0)
const conditional = await worker.fetch(new Request(origin + '/snapshots/campus.json', {
  headers: { 'If-None-Match': `W/"${initial.schedule.version}"` },
}), env, ctx)
assert.equal(conditional.status, 304)
await call('/api/admin/events', { status: 401 })
await call('/api/admin/events', { token: owner.replace(/.$/, 'a') + 'x', status: 401 })
await call('/api/admin/login', { method: 'POST', input: { username: 'owner', password: newKey() }, status: 401 })
// Only failed logins count: ten wrong keys lock that username from that address,
// a correct key still works for another username, and successful logins never count.
for (let i = 0; i < 10; i++) await call('/api/admin/login', { method: 'POST', input: { username: 'ghost', password: newKey() }, status: 401 })
await call('/api/admin/login', { method: 'POST', input: { username: 'ghost', password: newKey() }, status: 429 })
for (let i = 0; i < 12; i++) await login('owner', password)
// Sign-out ends the session on the server, logins and publishes are audit-logged, JSON carries nosniff.
const spare = await login('owner', password)
await call('/api/admin/events', { token: spare })
await call('/api/admin/logout', { method: 'POST', token: spare })
await call('/api/admin/events', { token: spare, status: 401 })
await call('/api/admin/snapshots/publish', { method: 'POST', token: owner })
assert.ok(sqlite.prepare("SELECT 1 FROM audit WHERE action='login' AND actor_username='owner'").get())
assert.ok(sqlite.prepare("SELECT 1 FROM audit WHERE action='publish' AND target_type='snapshot'").get())
assert.equal((await worker.fetch(new Request(origin + '/api/admin/events', { headers: { Authorization: `Bearer ${owner}` } }), env, ctx)).headers.get('X-Content-Type-Options'), 'nosniff')
const festAdmin = await call('/api/admin/fest-admins', { method: 'POST', token: owner, input: { username: 'festival' }, status: 201 })
const festival = await login('festival', festAdmin.generated_password)
const { id: event } = await call('/api/admin/events', { method: 'POST', token: festival, status: 201, input: {
  name: 'Campus event', fest: 'Demo', department: 'CSE', date: '2026-12-01', location_id: 'cse-block',
  start_time: '09:00', end_time: '10:00', description: 'An event', contact_info: 'private@example.test',
} })
// Event days have no next-day end field. Check merged partial edits too.
for (const end_time of ['11:00', '17:00']) {
  await call('/api/admin/events', { method: 'POST', token: festival, status: 422, input: {
    name: 'Invalid hours', fest: 'Demo', department: 'CSE', date: '2026-12-01', location_id: 'cse-block',
    start_time: '17:00', end_time, description: 'Same day',
  } })
}
for (const input of [{ start_time: '10:01' }, { end_time: '09:00' }]) {
  await call(`/api/admin/events/${event}`, { method: 'PATCH', token: festival, status: 422, input })
}
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xioAAAAASUVORK5CYII=', 'base64'))
const image = new FormData()
image.append('file', new Blob([png], { type: 'image/png' }), 'poster.png')
image.append('is_poster', 'true')
const eventImage = await call(`/api/admin/events/${event}/images`, { method: 'POST', token: festival, input: image, status: 201 })
const mediaPath = new URL(eventImage.url).pathname
const eventQRPath = `/api/events/${event}/qr`
const previewPath = `/api/admin/events/${event}/images/${eventImage.id}`
const privateQRPath = `/api/admin/events/${event}/qr`
const missingImage = await public404('/media/nonexistent')
assert.equal(new Headers(missingImage.headers).get('X-Content-Type-Options'), 'nosniff')
for (const path of [mediaPath, eventQRPath, '/api/events/nonexistent/qr']) {
  assert.deepEqual(await public404(path), missingImage, path)
}
sqlite.prepare('INSERT INTO media (id,mime,bytes) VALUES (?,?,?)').run('orphan-media', 'image/png', png)
assert.deepEqual(await public404('/media/orphan-media'), missingImage)
await call(`/api/events/${event}`, { status: 404 })
for (const path of ['/api/events', '/snapshots/campus.json', '/api/public-data']) {
  const serialized = JSON.stringify(await call(path))
  assert.ok(!serialized.includes(event) && !serialized.includes(eventImage.id), path)
}
await call(previewPath, { status: 401 })
await call(privateQRPath, { status: 401 })
const otherAdmin = await call('/api/admin/fest-admins', { method: 'POST', token: owner, input: { username: 'other' }, status: 201 })
const unrelated = await login('other', otherAdmin.generated_password)
await call(previewPath, { token: unrelated, status: 404 })
await call(privateQRPath, { token: unrelated, status: 404 })
for (const token of [festival, owner]) {
  const response = await call(previewPath, { token })
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png)
  assert.match(await (await call(privateQRPath, { token })).text(), /<svg/)
}
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: festival, status: 403 })
// Rows saved before the time-order guard still require validation on approval.
const setEnd = sqlite.prepare("UPDATE events SET data=json_set(data,'$.end_time',?) WHERE id=?")
setEnd.run('08:00', event)
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: owner, status: 422 })
setEnd.run('10:00', event)
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: owner })
const published = await call('/snapshots/campus.json')
assert.ok(published.schedule.version > initial.schedule.version)
assert.equal(published.schedule.data[0].id, event)
assert.equal(published.schedule.data[0].contact_info, undefined)
assert.equal((await call('/api/admin/events', { token: owner }))[0].contact_info, 'private@example.test')
const qr = await call(eventQRPath)
assert.equal(qr.headers.get('X-Content-Type-Options'), 'nosniff')
assert.match(await qr.text(), /<svg/)
assert.deepEqual(new Uint8Array(await (await call(mediaPath)).arrayBuffer()), png)
await call(`/api/admin/events/${event}/request-changes`, { method: 'PATCH', token: owner })
assert.deepEqual(await public404(mediaPath), missingImage)
assert.deepEqual(await public404(eventQRPath), missingImage)
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: owner })
// The schedule switch takes events out of every public view at once, and brings them back.
assert.equal((await call('/api/admin/snapshots/status', { token: owner })).schedule_enabled, true)
for (const [token, status] of [[undefined, 401], [festival, 403]]) {
  await call('/api/admin/schedule/off', { method: 'PATCH', token, status })
}
const beforeSwitch = await call('/api/public-data')
await call('/api/admin/schedule/off', { method: 'PATCH', token: owner })
assert.equal((await call('/api/admin/snapshots/status', { token: owner })).schedule_enabled, false)
const switchedOff = validateSnapshot(await call('/api/public-data'))
assert.ok(switchedOff.schedule.version > beforeSwitch.schedule.version)
assert.equal(switchedOff.schedule.meta.off, true)
assert.deepEqual([switchedOff.schedule.data, switchedOff.schedule.meta.qr_ids, switchedOff.posters.data], [[], [], []])
assert.deepEqual(switchedOff.closures.data, beforeSwitch.closures.data)
assert.deepEqual(await call('/api/events'), [])
await call(`/api/events/${event}`, { status: 404 })
assert.deepEqual(await public404(eventQRPath), missingImage)
assert.deepEqual(await public404(mediaPath), missingImage)
assert.equal((await call('/api/admin/events', { token: owner }))[0].id, event)
assert.throws(() => validateSnapshot({ ...switchedOff, schedule: { ...switchedOff.schedule, meta: { ...switchedOff.schedule.meta, off: false } } }))
await call('/api/admin/schedule/maybe', { method: 'PATCH', token: owner, status: 404 })
await call('/api/admin/schedule/on', { method: 'PATCH', token: owner })
const switchedOn = validateSnapshot(await call('/api/public-data'))
assert.equal(switchedOn.schedule.meta.off, undefined)
assert.equal(switchedOn.schedule.data[0].id, event)
// The reserved switch row stays in D1 but never appears as a road.
assert.deepEqual(switchedOn.closures.data, beforeSwitch.closures.data)
const road = initial.closures.data[0].id
await call(`/api/admin/road-segments/${road}/close`, { method: 'PATCH', token: owner })
assert.equal((await call('/snapshots/campus.json')).closures.data[0].closed, true)
await call(`/api/admin/road-segments/${road}/open`, { method: 'PATCH', token: owner })
const route = await call('/api/route?from_id=main-gate&to_id=cse-block')
assert.ok(route.distance_m > 0 && route.path.length > 1)
// Publish starts one site update when a hook is set, and never shows its address.
{
  const realFetch = globalThis.fetch, calls = []
  const publish = async (token, status, reply) => {
    globalThis.fetch = async (address, init) => { calls.push([String(address), init.method]); return reply() }
    try { return JSON.stringify(await call('/api/admin/snapshots/publish', { method: 'POST', token, status })) }
    finally { globalThis.fetch = realFetch }
  }
  assert.match(await publish(owner, 200, () => new Response()), /"updating":false/)
  assert.equal(calls.length, 0, 'No hook, no request')
  env.PUBLISH_HOOK_URL = 'https://hook.test/secret-id'
  const started = JSON.parse(await publish(owner, 200, () => new Response('{}')))
  assert.equal(started.updating, true)
  assert.equal(started.version, (await call('/api/public-data')).schedule.version, 'The console waits for the version the build will ship')
  assert.deepEqual(calls, [['https://hook.test/secret-id', 'POST']])
  await publish(festival, 403, () => new Response('{}'))
  await publish(undefined, 401, () => new Response('{}'))
  assert.equal(calls.length, 1, 'Only a Super Admin can start an update')
  for (const reply of [() => new Response('secret-id', { status: 500 }), () => { throw new Error('secret-id') }]) {
    const answer = await publish(owner, 502, reply)
    assert.match(answer, /could not start/)
    assert.doesNotMatch(answer, /secret-id/)
  }
  delete env.PUBLISH_HOOK_URL
}
// A change made from an outdated copy is refused, whoever makes it, and the revision stays private.
const current = async () => (await call('/api/admin/events', { token: owner })).find(row => row.id === event)
const stale = (await current()).revision
await call(`/api/admin/events/${event}?revision=${stale}`, { method: 'PATCH', token: owner, input: { room_number: 'A-101' } })
const latest = await current()
assert.ok(latest.revision > stale)
for (const [path, input] of [['', { room_number: 'B-202' }], ['/verify'], ['/request-changes']]) {
  await call(`/api/admin/events/${event}${path}?revision=${stale}`, { method: 'PATCH', token: owner, input, status: 409 })
}
assert.deepEqual(await current(), latest, 'A refused change must leave the event as it was')
for (const path of ['/api/events', '/snapshots/campus.json', '/api/public-data']) {
  assert.ok(!JSON.stringify(await call(path)).includes('"revision"'), path + ' must not expose the event revision')
}
// Nobody reaches an admin address without a session, and a Fest Admin reaches no Super Admin action.
const staffOnly = [
  ['GET', '/api/admin/events'], ['POST', '/api/admin/events'], ['PATCH', `/api/admin/events/${event}`], ['DELETE', `/api/admin/events/${event}`],
  ['GET', `/api/admin/events/${event}/qr`], ['POST', `/api/admin/events/${event}/images`], ['PATCH', '/api/admin/account'], ['POST', '/api/admin/logout'],
]
const superOnly = [
  ['PATCH', `/api/admin/events/${event}/verify`], ['PATCH', `/api/admin/events/${event}/reject`], ['PATCH', `/api/admin/events/${event}/request-changes`],
  ['GET', '/api/admin/fest-admins'], ['POST', '/api/admin/fest-admins'], ['PATCH', '/api/admin/fest-admins/test-admin/disable'],
  ['POST', '/api/admin/fest-admins/test-admin/reset-password'], ['DELETE', '/api/admin/fest-admins/test-admin'],
  ['POST', '/api/admin/snapshots/publish'], ['GET', '/api/admin/snapshots/status'], ['PATCH', '/api/admin/schedule/off'],
  ['PATCH', `/api/admin/road-segments/${road}/close`], ['POST', '/api/admin/locations/main-canteen/menu'],
  ['GET', '/api/admin/audit-log'], ['GET', '/api/admin/analytics/summary'],
]
for (const [method, path] of [...staffOnly, ...superOnly]) {
  await call(path, { method, status: 401 })
  await call(path, { method, token: 'made-up-session', status: 401 })
}
for (const [method, path] of superOnly) await call(path, { method, token: festival, status: 403 })
// The map tools are gone from the server too.
for (const tool of ['devtools/graph', 'devtools/stats', 'devtools/snap', 'devtools/route-inspect', 'devtools/export/json', 'diagnostics/menu-system']) {
  await call(`/api/admin/${tool}`, { token: owner, status: 404 })
}

const venue = (await call('/api/locations?category=food'))[0].id
const menu = new FormData()
menu.append('file', new Blob([png], { type: 'image/png' }), 'menu.png')
menu.append('date', new Date().toISOString().slice(0, 10))
const uploaded = await call(`/api/admin/locations/${venue}/menu`, { method: 'POST', token: owner, input: menu, status: 201 })
assert.equal((await call('/snapshots/campus.json')).menus.data[venue][uploaded.date].id, uploaded.id)
assert.deepEqual(new Uint8Array(await (await call(new URL(uploaded.image_url).pathname)).arrayBuffer()), png)
await call(`/api/admin/locations/${venue}/menu?date=${uploaded.date}`, { method: 'DELETE', token: owner })
await call(new URL(uploaded.image_url).pathname, { status: 404 })
const realNow = Date.now
const menuTestTime = realNow()
const daysFromNow = days => new Date(menuTestTime + days * 86400000).toISOString().slice(0, 10)
Date.now = () => menuTestTime
try {
  const boundaryMenus = [
    [daysFromNow(-1), 200],
    [daysFromNow(-2), 404],
    [daysFromNow(7), 200],
  ]
  for (const [date, status] of boundaryMenus) {
    menu.set('date', date)
    const item = await call(`/api/admin/locations/${venue}/menu`, { method: 'POST', token: owner, input: menu, status: 201 })
    const snapshot = (await call('/snapshots/campus.json')).menus
    assert.equal(snapshot.meta.date_from, daysFromNow(-1))
    const path = new URL(item.image_url).pathname
    if (status === 200) {
      assert.equal(snapshot.data[venue][date].id, item.id)
      assert.deepEqual(new Uint8Array(await (await call(path)).arrayBuffer()), png, date)
    } else {
      assert.equal(snapshot.data[venue]?.[date], undefined)
      assert.deepEqual(await public404(path), missingImage, date)
    }
  }
} finally {
  Date.now = realNow
}
await call('/api/feedback', { method: 'POST', input: { rating: 4, arrived: true }, status: 404 })
await call('/api/admin/feedback', { token: owner, status: 404 })
const admin = (await call('/api/admin/fest-admins', { token: owner })).find(row => row.username === 'festival')
await call(`/api/admin/fest-admins/${admin.id}/disable`, { method: 'PATCH', token: owner })
await call('/api/admin/events', { token: festival, status: 401 })
const rotated = await call('/api/admin/account', { method: 'PATCH', token: owner, input: { current_password: password, rotate_key: true } })
assert.equal(rotated.generated_password.length, 43)
await call('/api/admin/events', { token: owner, status: 401 })
await login('owner', rotated.generated_password)
console.log('PASS: D1 login, session revocation, roles, every admin address refused without a session, event approval/privacy, closure updates, routing, QR, menus/media, and retired feedback endpoints return 404.')
