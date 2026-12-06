export class HttpError extends Error {
  constructor(status, detail) {
    super(detail)
    this.status = status
  }
}

export function fail(status, detail) {
  throw new HttpError(status, detail)
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } })
}

export async function body(request, maxBytes = 32768) {
  if (Number(request.headers.get('Content-Length')) > maxBytes) fail(413, 'Request is too large.')
  if (!request.body) return {}
  const reader = request.body.getReader()
  let size = 0
  const chunks = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      fail(413, 'Request is too large.')
    }
    chunks.push(value)
  }
  return new Blob(chunks)
}

export async function readJSON(request) {
  const input = await body(request)
  if (!(input instanceof Blob)) return {}
  let data
  try { data = JSON.parse(await input.text()) } catch { fail(400, 'Expected valid JSON.') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Expected a JSON object.')
  return data
}

export function text(value, name, max, required = false) {
  if (value == null || value === '') {
    if (required) fail(422, `${name} is required.`)
    return ''
  }
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    fail(422, `${name} must be text of at most ${max} characters.`)
  }
  return value.trim()
}

export function stmt(db, sql, ...args) {
  const query = db.prepare(sql)
  return args.length ? query.bind(...args) : query
}

export async function rows(db, sql, ...args) {
  return (await stmt(db, sql, ...args).all()).results
}

export const first = (db, sql, ...args) => stmt(db, sql, ...args).first()
export const run = (db, sql, ...args) => stmt(db, sql, ...args).run()
