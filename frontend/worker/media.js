import { audit, onlySuper } from './auth.js'
import { dateValue, getEvent, publicEventPredicate, requireOwner, venues } from './events.js'
import { body, fail, first, json, rows, stmt, text } from './http.js'
import { publicMenuSince } from './snapshots.js'

const maxImageBytes = 1024 * 1024
const ascii = (bytes, offset, value) => [...value].every((c, i) => bytes[offset + i] === c.charCodeAt(0))

function imageType(bytes) {
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp'
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif'
  fail(415, 'Upload a WebP, PNG, JPEG or GIF image.')
}

async function upload(request) {
  const raw = await body(request, maxImageBytes + 16384)
  let form
  try {
    form = await new Response(raw instanceof Blob ? raw : null, {
      headers: { 'Content-Type': request.headers.get('Content-Type') || '' },
    }).formData()
  } catch { fail(400, 'Expected a multipart image upload.') }
  const file = form.get('file')
  if (!(file instanceof Blob) || !file.size) fail(422, 'Choose an image first.')
  if (file.size > maxImageBytes) fail(413, 'Images must be 1 MiB or smaller.')
  const bytes = await file.arrayBuffer()
  return { bytes, form, mime: imageType(new Uint8Array(bytes)) }
}

export function publicImageNotFound() {
  return json({ detail: 'Image not found.' }, 404, { 'X-Content-Type-Options': 'nosniff' })
}

function imageResponse(media, cacheControl) {
  return new Response(new Uint8Array(media.bytes), {
    headers: { 'Content-Type': media.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cacheControl },
  })
}

export async function serveMedia(db, id) {
  const media = await first(db, `SELECT m.mime, m.bytes FROM media m
    LEFT JOIN events e ON e.id=m.event_id
    WHERE m.id=? AND (${publicEventPredicate} OR (
      m.event_id IS NULL AND EXISTS (SELECT 1 FROM menus WHERE media_id=m.id AND date>=?)
    ))`, id, publicMenuSince())
  return media ? imageResponse(media, 'public, max-age=60') : publicImageNotFound()
}

export async function serveMenu(db, venue, date) {
  const row = await first(db, 'SELECT data FROM menus WHERE venue_id=? AND date=?', venue, dateValue(date))
  if (!row) fail(404, 'No menu was uploaded for this date.')
  return json(JSON.parse(row.data))
}

export async function adminMenu(request, url, db, admin, venue) {
  onlySuper(admin)
  if (!['food', 'dining'].includes(venues.get(venue)?.category)) fail(404, 'Food venue not found.')
  if (request.method === 'DELETE') {
    const date = dateValue(url.searchParams.get('date'))
    const previous = await first(db, 'SELECT media_id FROM menus WHERE venue_id=? AND date=?', venue, date)
    if (!previous) fail(404, 'Menu not found.')
    await db.batch([
      stmt(db, 'DELETE FROM menus WHERE venue_id=? AND date=? AND media_id=?', venue, date, previous.media_id),
      stmt(db, 'DELETE FROM media WHERE id=? AND NOT EXISTS (SELECT 1 FROM menus WHERE media_id=?)', previous.media_id, previous.media_id),
      audit(db, admin, 'menu_delete', 'menu', `${venue}:${date}`),
    ])
    return json({ message: 'Menu removed.' })
  }
  if (request.method !== 'POST') fail(404, 'Endpoint not found.')
  const { bytes, form, mime } = await upload(request)
  const date = dateValue(form.get('date'))
  const id = crypto.randomUUID()
  const data = {
    id, venue_id: venue, date, image_url: `${url.origin}/media/${id}`,
    description: text(form.get('description'), 'Description', 1000),
    updated_at: new Date().toISOString(),
  }
  await db.batch([
    stmt(db, 'INSERT INTO media (id,mime,bytes) VALUES (?,?,?)', id, mime, bytes),
    // The reference may be changed by another admin between requests. Delete
    // the superseded file in the same batch after replacing the menu pointer.
    stmt(db, 'INSERT INTO menus (venue_id,date,media_id,data) VALUES (?,?,?,?) ON CONFLICT(venue_id,date) DO UPDATE SET media_id=excluded.media_id,data=excluded.data',
      venue, date, id, JSON.stringify(data)),
    stmt(db, 'DELETE FROM media WHERE event_id IS NULL AND id NOT IN (SELECT media_id FROM menus)'),
    audit(db, admin, 'menu_upload', 'menu', `${venue}:${date}`),
  ])
  return json(data, 201)
}

export async function eventImages(request, url, db, admin, eventId, imageId) {
  const event = await getEvent(db, eventId)
  requireOwner(event, admin)
  if (request.method === 'GET' && imageId) {
    const media = await first(db, 'SELECT mime, bytes FROM media WHERE id=? AND event_id=?', imageId, eventId)
    return media ? imageResponse(media, 'private, no-store') : publicImageNotFound()
  }
  const saved = await rows(db, 'SELECT id, is_poster FROM media WHERE event_id=? ORDER BY rowid', eventId)
  const shape = row => ({ ...row, is_poster: Boolean(row.is_poster), url: `${url.origin}/media/${row.id}` })
  if (request.method === 'GET' && !imageId) return json(saved.map(shape))
  if (event.status === 'verified') onlySuper(admin)
  const data = JSON.parse(event.data)
  let commands, patch, response
  if (request.method === 'POST' && !imageId) {
    const { bytes, form, mime } = await upload(request)
    const poster = form.get('is_poster') === 'true'
    if (!poster && (data.photo_urls || []).length >= 10) fail(422, 'An event can have at most ten gallery images.')
    const image = shape({ id: crypto.randomUUID(), is_poster: Number(poster) })
    patch = poster ? { poster_url: image.url } : { photo_urls: [...(data.photo_urls || []), image.url] }
    commands = [
      stmt(db, 'INSERT INTO media (id,event_id,is_poster,mime,bytes) SELECT ?,?,?,?,? WHERE changes()>0',
        image.id, eventId, Number(poster), mime, bytes),
    ]
    if (poster) commands.push(stmt(db, 'DELETE FROM media WHERE event_id=? AND is_poster=1 AND id<>? AND changes()>0', eventId, image.id))
    response = json({ ...image, bytes: bytes.byteLength }, 201)
  } else if (request.method === 'DELETE' && imageId) {
    const existing = saved.find(item => item.id === imageId)
    if (!existing) fail(404, 'Image not found.')
    const address = shape(existing).url
    patch = existing.is_poster ? { poster_url: data.poster_url === address ? '' : data.poster_url || '' }
      : { photo_urls: (data.photo_urls || []).filter(link => link !== address) }
    commands = [stmt(db, 'DELETE FROM media WHERE id=? AND event_id=? AND changes()>0', imageId, eventId)]
    response = json({ message: 'Image removed.' })
  } else fail(404, 'Endpoint not found.')
  const [update] = await db.batch([
    stmt(db, 'UPDATE events SET data=json_patch(data,?),revision=revision+1 WHERE id=? AND revision=?',
      JSON.stringify(patch), eventId, event.revision),
    ...commands,
  ])
  if (!update.meta.changes) fail(409, 'The event changed. Reload it and retry.')
  await db.batch([audit(db, admin, request.method === 'POST' ? 'image_upload' : 'image_delete', 'event', eventId)])
  return response
}
