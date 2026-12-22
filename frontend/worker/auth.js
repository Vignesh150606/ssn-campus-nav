import { fail, first, json, readJSON, rows, stmt, text } from './http.js'

const encoder = new TextEncoder()
const sessionSeconds = 8 * 60 * 60

function base64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function newKey() {
  return base64(crypto.getRandomValues(new Uint8Array(32)))
}

export async function digest(value) {
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

function sameDigest(a, b) {
  let diff = a.length ^ b.length
  for (let i = 0; i < 43; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export function username(value) {
  const name = text(value, 'Username', 40, true)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,39}$/.test(name)) fail(422, 'Use 2–40 letters, numbers, dots, underscores or hyphens for the username.')
  return name
}

export async function limit(db, key, max, seconds) {
  const now = Math.floor(Date.now() / 1000)
  const hit = await first(db, `
    INSERT INTO request_limits (key, reset_at, hits) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET
      hits = CASE WHEN reset_at <= ? THEN 1 ELSE min(hits + 1, ?) END,
      reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END
    RETURNING hits`, key, now + seconds, now, max + 1, now)
  if (hit.hits > max) fail(429, 'Too many requests. Please try again later.')
}

async function locked(db, key, max) {
  const row = await first(db, 'SELECT hits FROM request_limits WHERE key = ? AND reset_at > ?',
    key, Math.floor(Date.now() / 1000))
  if (row && row.hits >= max) fail(429, 'Too many requests. Please try again later.')
}

export function audit(db, admin, action, type, id) {
  return stmt(db, 'INSERT INTO audit (actor_username, action, target_type, target_id) VALUES (?,?,?,?)',
    admin.username, action, type, id)
}

export async function login(request, db) {
  const input = await readJSON(request)
  const name = username(input.username)
  const key = text(input.password, 'Access key', 43, true)
  const ip = request.headers.get('CF-Connecting-IP') || 'local'
  // Only failed attempts count, and the user counter is per username and
  // address, so strangers cannot lock a real admin out.
  const ipKey = `login-ip:${await digest(ip)}`
  const userKey = `login-user:${await digest(`${name.toLowerCase()}|${ip}`)}`
  await locked(db, ipKey, 30)
  await locked(db, userKey, 10)
  const admin = await first(db, 'SELECT * FROM admins WHERE username = ?', name)
  const hash = await digest(key)
  if (!sameDigest(hash, admin?.key_hash || '0'.repeat(43)) || !admin || admin.disabled) {
    await limit(db, ipKey, 30, 600)
    await limit(db, userKey, 10, 600)
    fail(401, 'Invalid username or access key.')
  }
  const now = Math.floor(Date.now() / 1000)
  const claims = { username: admin.username, role: admin.role, sub: admin.id, exp: now + sessionSeconds }
  // The last segment is an opaque random session credential. The Worker
  // authenticates the digest of the entire token in D1 and never trusts
  // claims supplied by a caller. The frontend reads claims for display.
  const token = `eyJ0eXAiOiJTU04ifQ.${base64(encoder.encode(JSON.stringify(claims)))}.${newKey()}`
  await db.batch([
    stmt(db, 'DELETE FROM sessions WHERE expires <= ?', now),
    stmt(db, 'DELETE FROM request_limits WHERE reset_at <= ?', now),
    stmt(db, 'INSERT INTO sessions VALUES (?,?,?,?)', await digest(token), admin.id, admin.generation, claims.exp),
    stmt(db, 'UPDATE admins SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?', admin.id),
    audit(db, admin, 'login', 'admin', admin.id),
  ])
  return json({ access_token: token, token_type: 'bearer', username: admin.username, role: admin.role })
}

export async function authenticate(request, db) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,1024})$/i)?.[1]
  if (!token) fail(401, 'Sign in to continue.')
  const admin = await first(db, `SELECT a.id, a.username, a.role FROM sessions s
    JOIN admins a ON s.admin_id = a.id
    WHERE s.token_hash = ? AND s.expires > ? AND a.disabled = 0 AND s.generation = a.generation`,
  await digest(token), Math.floor(Date.now() / 1000))
  if (!admin) fail(401, 'Your session has expired or been revoked.')
  return admin
}

// Ends the caller's own session on the server (the token was already checked by authenticate).
export async function logout(request, db) {
  const token = request.headers.get('Authorization').match(/^Bearer ([A-Za-z0-9_.-]{1,1024})$/i)[1]
  await db.batch([stmt(db, 'DELETE FROM sessions WHERE token_hash = ?', await digest(token))])
  return json({ message: 'Signed out.' })
}

export function onlySuper(admin) {
  if (admin.role !== 'superadmin') fail(403, 'This action requires a Super Admin.')
}

export async function account(request, db, admin) {
  const input = await readJSON(request)
  const row = await first(db, 'SELECT key_hash, generation FROM admins WHERE id = ?', admin.id)
  const current = text(input.current_password, 'Current access key', 43, true)
  if (!row || !sameDigest(await digest(current), row.key_hash)) fail(401, 'Current access key is incorrect.')
  const name = input.new_username ? username(input.new_username) : admin.username
  const rotation = input.rotate_key === true
  if (name === admin.username && !rotation) fail(422, 'Enter a new username or request a new access key.')
  if (await first(db, 'SELECT id FROM admins WHERE username = ? AND id <> ?', name, admin.id)) fail(409, 'That username is already in use.')
  const key = rotation ? newKey() : null
  // One transaction: the old key must not stop working unless the reply can carry the new one.
  const [update] = await db.batch([
    stmt(db, `UPDATE admins SET username=?, key_hash=?, generation=generation+?
      WHERE id=? AND generation=? AND disabled=0`, name, key ? await digest(key) : row.key_hash, Number(rotation), admin.id, row.generation),
    stmt(db, `INSERT INTO audit (actor_username,action,target_type,target_id)
      SELECT ?,'account_updated','admin',? WHERE changes()>0`, admin.username, admin.id),
  ])
  if (!update.meta.changes) fail(409, 'Your account changed. Sign in again.')
  return json({ username: name, logout_required: rotation, generated_password: key, message: 'Account updated.' })
}

export async function festAdmins(request, db, admin, id, action) {
  onlySuper(admin)
  if (!id && request.method === 'GET') {
    return json(await rows(db, `SELECT id, username, disabled, created_at, created_by_username, last_login_at
      FROM admins WHERE role='festadmin' ORDER BY username`))
  }
  if (!id && request.method === 'POST') {
    const name = username((await readJSON(request)).username)
    if (await first(db, 'SELECT id FROM admins WHERE username = ?', name)) fail(409, 'That username is already in use.')
    const key = newKey()
    const newId = crypto.randomUUID()
    await db.batch([
      stmt(db, 'INSERT INTO admins (id, username, role, key_hash, created_by_username) VALUES (?,?,?,?,?)',
        newId, name, 'festadmin', await digest(key), admin.username),
      audit(db, admin, 'fest_admin_created', 'admin', newId),
    ])
    return json({ username: name, generated_password: key, message: 'Fest Admin created.' }, 201)
  }
  if (!id) fail(404, 'Endpoint not found.')
  const target = await first(db, "SELECT username FROM admins WHERE id=? AND role='festadmin'", id)
  if (!target) fail(404, 'Fest Admin not found.')
  const key = action === 'reset-password' && request.method === 'POST' ? newKey() : null
  let op, auditAction
  if (key) {
    op = stmt(db, 'UPDATE admins SET key_hash=?, generation=generation+1 WHERE id=?', await digest(key), id)
    auditAction = 'password_reset'
  } else if (['disable', 'enable'].includes(action) && request.method === 'PATCH') {
    op = stmt(db, 'UPDATE admins SET disabled=?, generation=generation+1 WHERE id=?', Number(action === 'disable'), id)
    auditAction = action === 'disable' ? 'fest_admin_disabled' : 'fest_admin_enabled'
  } else if (!action && request.method === 'DELETE') {
    op = stmt(db, 'DELETE FROM admins WHERE id=?', id)
    auditAction = 'fest_admin_deleted'
  } else fail(404, 'Endpoint not found.')
  await db.batch([op, audit(db, admin, auditAction, 'admin', id)])
  return json({ username: target.username, generated_password: key, message: 'Fest Admin updated.' })
}
