import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/index.js'
import { digest, newKey } from '../worker/auth.js'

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
const festAdmin = await call('/api/admin/fest-admins', { method: 'POST', token: owner, input: { username: 'festival' }, status: 201 })
const festival = await login('festival', festAdmin.generated_password)
const { id: event } = await call('/api/admin/events', { method: 'POST', token: festival, status: 201, input: {
  name: 'Campus event', fest: 'Demo', department: 'CSE', date: '2026-12-01', location_id: 'cse-block',
  start_time: '09:00', end_time: '10:00', description: 'An event', contact_info: 'private@example.test',
} })
await call(`/api/events/${event}`, { status: 404 })
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: festival, status: 403 })
await call(`/api/admin/events/${event}/verify`, { method: 'PATCH', token: owner })
const published = await call('/snapshots/campus.json')
assert.ok(published.schedule.version > initial.schedule.version)
assert.equal(published.schedule.data[0].id, event)
assert.equal(published.schedule.data[0].contact_info, undefined)
assert.equal((await call('/api/admin/events', { token: owner }))[0].contact_info, 'private@example.test')
const qr = await call(`/api/events/${event}/qr`)
assert.match(await qr.text(), /<svg/)
const road = initial.closures.data[0].id
await call(`/api/admin/road-segments/${road}/close`, { method: 'PATCH', token: owner })
assert.equal((await call('/snapshots/campus.json')).closures.data[0].closed, true)
await call(`/api/admin/road-segments/${road}/open`, { method: 'PATCH', token: owner })
const route = await call('/api/route?from_id=main-gate&to_id=cse-block')
assert.ok(route.distance_m > 0 && route.path.length > 1)
assert.equal((await call('/api/admin/devtools/route-inspect?from_id=main-gate&to_id=cse-block', { token: owner })).node_sequence[0], 'main-gate')

const venue = (await call('/api/locations?category=food'))[0].id
const menu = new FormData()
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xioAAAAASUVORK5CYII=', 'base64'))
menu.append('file', new Blob([png], { type: 'image/png' }), 'menu.png')
menu.append('date', new Date().toISOString().slice(0, 10))
const uploaded = await call(`/api/admin/locations/${venue}/menu`, { method: 'POST', token: owner, input: menu, status: 201 })
assert.equal((await call('/snapshots/campus.json')).menus.data[venue][uploaded.date].id, uploaded.id)
assert.deepEqual(new Uint8Array(await (await call(new URL(uploaded.image_url).pathname)).arrayBuffer()), png)
await call(`/api/admin/locations/${venue}/menu?date=${uploaded.date}`, { method: 'DELETE', token: owner })
await call(new URL(uploaded.image_url).pathname, { status: 404 })
const feedback = await call('/api/feedback', { method: 'POST', input: { rating: 4, arrived: true }, status: 201 })
await call(`/api/admin/feedback/${feedback.id}`, { method: 'PATCH', token: owner, input: { status: 'reviewed' } })
assert.equal((await call('/api/admin/feedback?status=reviewed', { token: owner }))[0].id, feedback.id)
const [admin] = await call('/api/admin/fest-admins', { token: owner })
await call(`/api/admin/fest-admins/${admin.id}/disable`, { method: 'PATCH', token: owner })
await call('/api/admin/events', { token: festival, status: 401 })
const rotated = await call('/api/admin/account', { method: 'PATCH', token: owner, input: { current_password: password, rotate_key: true } })
assert.equal(rotated.generated_password.length, 43)
await call('/api/admin/events', { token: owner, status: 401 })
await login('owner', rotated.generated_password)
console.log('PASS: D1 login, session revocation, roles, event approval/privacy, closure updates, routing, QR, menus/media, and feedback.')
