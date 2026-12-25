import locations from '../public/data/locations.json' with { type: 'json' }
import { audit, onlySuper } from './auth.js'
import { fail, first, json, readJSON, rows, stmt, text } from './http.js'

export const venues = new Map(locations.map(item => [item.id, item]))
const fields = {
  name: 160, fest: 80, department: 100, location_id: 80, date: 10,
  start_time: 5, end_time: 5, description: 4000, organizer: 160,
  category: 80, contact_info: 160, registration_link: 2048, poster_url: 2048,
  building: 120, room_number: 80, floor: 80, wing: 80,
}
const required = new Set(['name', 'fest', 'department', 'location_id', 'date', 'start_time', 'end_time'])
export const publicEventFields = Object.freeze([
  'id', 'location', 'status', ...Object.keys(fields).filter(key => key !== 'contact_info'),
  'photo_urls', 'open_to_external', 'created_at',
])
export const publicEventStatus = 'verified'
const query = `SELECT e.id,e.status,e.owner,e.revision,e.data,a.username AS created_by_username
  FROM events e LEFT JOIN admins a ON a.id=e.owner`

export function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    fail(422, 'Enter a valid date (YYYY-MM-DD).')
  }
  return value
}

function safeURL(value) {
  if (!value) return ''
  let url
  try { url = new URL(value) } catch { fail(422, 'Enter a valid web URL.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(422, 'Use an HTTP or HTTPS URL.')
  return url.href
}

function checkEventTimes({ start_time, end_time }) {
  if (start_time >= end_time) fail(422, 'End time must be after start time on the same day.')
}

function eventInput(input, create = false) {
  const out = {}
  for (const [key, max] of Object.entries(fields)) {
    if (!(key in input) && !create) continue
    let value = text(input[key], key, max, required.has(key))
    if (key === 'date') value = dateValue(value)
    if (key === 'location_id' && !venues.has(value)) fail(422, 'Choose a campus venue.')
    if (key.endsWith('_time') && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) fail(422, 'Enter valid event times.')
    if (key === 'registration_link' || key === 'poster_url') value = safeURL(value)
    out[key] = value
  }
  if ('photo_urls' in input) {
    if (input.photo_urls != null && (!Array.isArray(input.photo_urls) || input.photo_urls.length > 10)) fail(422, 'Use at most ten photo URLs.')
    out.photo_urls = (input.photo_urls || []).map(i => safeURL(text(i, 'Photo URL', 2048, true)))
  }
  if (create || 'open_to_external' in input) {
    if ('open_to_external' in input && typeof input.open_to_external !== 'boolean') fail(422, 'Invalid admission setting.')
    out.open_to_external = input.open_to_external ?? true
  }
  return out
}

const changedEvent = 'This event changed after you opened it, so nothing was saved. Check the latest version in the list, then try again.'

export function serializeEvent(row, privateView = false) {
  const data = JSON.parse(row.data)
  const event = { id: row.id, location: venues.get(data.location_id) || null, status: row.status }
  const dataFields = privateView ? [...publicEventFields.slice(3), 'contact_info'] : publicEventFields.slice(3)
  for (const field of dataFields) {
    if (field in data) event[field] = data[field]
  }
  if (privateView) Object.assign(event, {
    revision: row.revision, created_by: row.owner, created_by_username: row.created_by_username,
    ...Object.fromEntries(['review_notes', 'rejection_reason', 'reviewed_at', 'reviewed_by_username']
      .filter(key => key in data).map(key => [key, data[key]])),
  })
  return event
}

// The admin switch that takes the whole events schedule out of public data. It is a
// reserved row in `closures`, so the existing triggers publish it and no new table is needed.
export const scheduleOffId = 'setting:schedule_off'
export const publicEventPredicate = `e.status='${publicEventStatus}'
  AND NOT EXISTS (SELECT 1 FROM closures WHERE id='${scheduleOffId}' AND closed=1)`
export const scheduleQuery = `SELECT e.id, e.status, e.data FROM events e WHERE ${publicEventPredicate}
  ORDER BY json_extract(e.data,'$.date'), json_extract(e.data,'$.start_time'), e.id`

export function getPublicEvent(db, id) {
  return first(db, query + ` WHERE e.id=? AND ${publicEventPredicate}`, id)
}

export async function getEvent(db, id) {
  return first(db, query + ' WHERE e.id=?', id)
}

export function requireOwner(row, admin) {
  if (!row) fail(404, 'Event not found.')
  if (admin.role !== 'superadmin' && row.owner !== admin.id) fail(404, 'Event not found.')
}

export async function adminEvents(request, url, db, admin, id, action) {
  if (!id && request.method === 'GET') {
    const visible = admin.role === 'superadmin'
      ? await rows(db, query + ' ORDER BY e.rowid DESC')
      : await rows(db, query + ' WHERE e.owner=? ORDER BY e.rowid DESC', admin.id)
    return json(visible.map(row => serializeEvent(row, true)))
  }
  if (!id && request.method === 'POST') {
    const input = eventInput(await readJSON(request), true)
    checkEventTimes(input)
    const label = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 65) || 'event'
    const newId = `${label}-${crypto.randomUUID().slice(0, 8)}`
    await db.batch([
      stmt(db, "INSERT INTO events (id,owner,status,data) VALUES (?,?,'pending',?)",
        newId, admin.id, JSON.stringify({ ...input, created_at: new Date().toISOString() })),
      audit(db, admin, 'fest_submitted', 'event', newId),
    ])
    return json({ id: newId, event_id: newId, status: 'pending', message: 'Event submitted for review.' }, 201)
  }
  if (!id) fail(404, 'Endpoint not found.')
  const row = await getEvent(db, id)
  requireOwner(row, admin)
  if (!action && request.method === 'DELETE') {
    onlySuper(admin)
    await db.batch([stmt(db, 'DELETE FROM events WHERE id=?', id), audit(db, admin, 'fest_deleted', 'event', id)])
    return json({ message: 'Event deleted.' })
  }
  if (request.method !== 'PATCH') fail(404, 'Endpoint not found.')
  let patch, nextStatus, auditAction
  if (!action) {
    if (admin.role !== 'superadmin' && row.status === 'verified') fail(403, 'An approved event can only be edited by a Super Admin.')
    patch = eventInput(await readJSON(request))
    nextStatus = admin.role === 'superadmin' ? row.status : 'pending'
    auditAction = 'fest_updated'
  } else {
    onlySuper(admin)
    const transitions = {
      verify: ['verified', 'fest_approved'],
      reject: ['rejected', 'fest_rejected'],
      'request-changes': ['needs_changes', 'fest_needs_changes'],
    }
    if (!Object.hasOwn(transitions, action)) fail(404, 'Endpoint not found.')
    ;[nextStatus, auditAction] = transitions[action]
    patch = {
      review_notes: text(url.searchParams.get('notes'), 'Notes', 1500),
      rejection_reason: text(url.searchParams.get('reason'), 'Reason', 1500),
      reviewed_at: new Date().toISOString(), reviewed_by_username: admin.username,
    }
  }
  // The console sends the revision it loaded, so nobody overwrites or approves a version they have not seen.
  const seen = url.searchParams.get('revision')
  if (seen !== null && seen !== String(row.revision)) fail(409, changedEvent)
  if (!action || action === 'verify') checkEventTimes({ ...JSON.parse(row.data), ...patch })
  const [update] = await db.batch([
    stmt(db, 'UPDATE events SET status=?, data=json_patch(data,?), revision=revision+1 WHERE id=? AND revision=?',
      nextStatus, JSON.stringify(patch), id, row.revision),
    stmt(db, `INSERT INTO audit (actor_username,action,target_type,target_id)
      SELECT ?,?,'event',? WHERE changes()>0`, admin.username, auditAction, id),
  ])
  if (!update.meta.changes) fail(409, changedEvent)
  return json({ status: nextStatus, message: 'Event updated.' })
}
