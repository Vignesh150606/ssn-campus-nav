import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { publicEventFields, publicEventStatus } from '../worker/events.js'

const names = ['schedule', 'closures', 'menus', 'posters']
const repo = fileURLToPath(new URL('../../', import.meta.url))
const dataDir = fileURLToPath(new URL('../public/data/', import.meta.url))
const pointerPath = 'frontend/public/data/version.json'
export const publicSource = 'https://campus-nav.ssn-campus-nav.workers.dev/snapshots/campus.json'
const validFile = /^snapshot\.[a-f0-9]{64}\.json$/
const string = value => typeof value === 'string'
const boolean = value => typeof value === 'boolean'
const number = Number.isFinite
const arrayOf = validate => value => Array.isArray(value) && value.every(validate)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const date = value => string(value) && /^\d{4}-\d{2}-\d{2}$/.test(value)
const timestamp = value => string(value) && Number.isFinite(Date.parse(value))
const id = value => string(value) && /^[a-zA-Z0-9_-]+$/.test(value)
const url = value => {
  if (value === '') return true
  if (!string(value)) return false
  try {
    const address = new URL(value)
    return ['https:', 'http:'].includes(address.protocol) && !address.username && !address.password
  } catch { return false }
}

function record(value, rules, required = Object.keys(rules)) {
  return object(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, item]) => Object.hasOwn(rules, key) && rules[key](item))
}

const location = value => value === null || record(value, {
  id, name: string, category: string, department: value => value === null || string(value), lat: number, lng: number,
  floors: number, accessible: boolean, description: string, facilities: arrayOf(string),
}, ['id', 'name', 'lat', 'lng'])
const eventRules = Object.fromEntries(publicEventFields.map(key => [key, string]))
Object.assign(eventRules, {
  id, location, status: value => value === publicEventStatus, date, location_id: id,
  registration_link: url, poster_url: url, photo_urls: arrayOf(url),
  open_to_external: boolean, created_at: timestamp,
})
const event = value => record(value, eventRules, ['id', 'location', 'status', 'name', 'location_id', 'date'])
const closure = value => record(value, {
  id, name: string, description: string, closed: boolean,
  bbox: bounds => record(bounds, { lat_min: number, lat_max: number, lng_min: number, lng_max: number }) &&
    bounds.lat_min <= bounds.lat_max && bounds.lng_min <= bounds.lng_max,
})
const menu = value => record(value, {
  id, venue_id: id, date, image_url: url, description: string, updated_at: timestamp,
})
const mapOf = (value, validKey, validValue) => object(value) &&
  Object.entries(value).every(([key, item]) => validKey(key) && validValue(item, key))

export function validateSnapshot(snapshot) {
  const envelope = (meta, data) => item => record(item, {
    schema: version => version === 1,
    version: value => Number.isSafeInteger(value) && value >= 0,
    updated_at: timestamp, meta, data,
  })
  if (!record(snapshot, {
    schedule: envelope(value => record(value, { qr_ids: arrayOf(id), off: item => item === true }, ['qr_ids']), arrayOf(event)),
    closures: envelope(value => record(value, {}), arrayOf(closure)),
    menus: envelope(value => record(value, { date_from: date, future_complete: value => value === true }),
      value => mapOf(value, id, (byDate, venue) => mapOf(byDate, date,
        (item, day) => menu(item) && item.venue_id === venue && item.date === day))),
    posters: envelope(value => record(value, {}), arrayOf(value => record(value, {
      event_id: id, poster_url: url, photo_urls: arrayOf(url),
    }))),
  })) throw new Error('Snapshot failed the public field allowlist or schema check.')
  const { schedule, posters, closures } = snapshot
  const ids = new Set(schedule.data.map(row => row.id))
  if (ids.size !== schedule.data.length || (schedule.meta.off && schedule.data.length) || new Set(closures.data.map(row => row.id)).size !== closures.data.length ||
      JSON.stringify(schedule.meta.qr_ids) !== JSON.stringify([...ids]) || posters.data.some(row => !ids.has(row.event_id)) ||
      names.some(name => snapshot[name].version !== schedule.version || snapshot[name].updated_at !== schedule.updated_at) ||
      Date.parse(schedule.updated_at) !== schedule.version) {
    throw new Error('Snapshot views have inconsistent public IDs or revisions.')
  }
  return snapshot
}

const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  : value
const serialize = value => JSON.stringify(canonical(value))
const sha256 = value => createHash('sha256').update(value).digest('hex')
const content = snapshot => names.map(name => [snapshot[name].meta, snapshot[name].data])

export function encodeSnapshot(snapshot, sequence) {
  // A single line without a terminator keeps the hash stable on Windows checkouts.
  const bytes = serialize(snapshot)
  const hash = sha256(bytes)
  return {
    bytes,
    pointer: { sequence, hash, file: 'snapshot.' + hash + '.json', generatedAt: snapshot.schedule.updated_at, schemaVersion: 1 },
  }
}

function committed(path, root) {
  try { return execFileSync('git', ['-C', root, 'show', 'HEAD:' + path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) }
  catch (error) {
    // Only an absent path at a valid HEAD is an initial publication.
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { stdio: 'ignore' })
    const files = execFileSync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD', '--', path], { encoding: 'utf8' })
    if (files.trim()) throw error
    return null
  }
}

function diffRows(oldRows, rows) {
  const before = new Map(oldRows.map(row => [row.id, serialize(row)]))
  const after = new Map(rows.map(row => [row.id, serialize(row)]))
  return {
    added: [...after.keys()].filter(key => !before.has(key)).length,
    removed: [...before.keys()].filter(key => !after.has(key)).length,
    changed: [...after].filter(([key, value]) => before.has(key) && before.get(key) !== value).length,
  }
}

async function atomicWrite(path, bytes) {
  const temp = join(dirname(path), '.snapshot-' + randomUUID())
  try {
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, path)
  } finally { await rm(temp, { force: true }) }
}

export async function exportSnapshot(snapshot, { since, dryRun = false, force = false, allowEmpty = false, root = repo, directory = dataDir } = {}) {
  validateSnapshot(snapshot)
  if (!allowEmpty && !snapshot.schedule.meta.off && !snapshot.schedule.data.length && !Object.keys(snapshot.menus.data).length) {
    throw new Error('Snapshot has no events or menus. Use --allow-empty only for an intentional empty publication.')
  }
  const generatedAt = snapshot.schedule.updated_at
  if (since !== undefined && (!timestamp(since) || Date.parse(generatedAt) <= Date.parse(since))) {
    throw new Error('Snapshot is stale. Expected a source revision newer than --since.')
  }
  const previousText = committed(pointerPath, root)
  const previous = previousText ? JSON.parse(previousText) : null
  if (previous && (!validFile.test(previous.file) || previous.file !== `snapshot.${previous.hash}.json` ||
      !Number.isSafeInteger(previous.sequence) || previous.sequence < 1 || previous.sequence >= Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid committed snapshot pointer.')
  }
  const previousBytes = previous ? committed('frontend/public/data/' + previous.file, root) : null
  if (previous && (!previousBytes || sha256(previousBytes) !== previous.hash)) {
    throw new Error('Committed snapshot payload is missing or has the wrong hash.')
  }
  const old = previousBytes ? validateSnapshot(JSON.parse(previousBytes)) : null
  if (old && !force && serialize(content(old)) === serialize(content(snapshot))) {
    throw new Error('No public content changed. Use --force only for an intentional republish.')
  }
  const { bytes, pointer } = encodeSnapshot(snapshot, (previous?.sequence ?? 0) + 1)
  if (allowEmpty) pointer.allowEmpty = true
  const changes = {
    events: diffRows(old?.schedule.data || [], snapshot.schedule.data),
    closures: diffRows(old?.closures.data || [], snapshot.closures.data),
  }
  if (!dryRun) {
    let retainedFile = previous?.file
    let retainedBytes = previousBytes
    if (retainedFile === pointer.file) {
      // A forced republish can advance the pointer without changing its hash.
      // Preserve the other distinct release for rollback in that case.
      const files = execFileSync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD:frontend/public/data'], { encoding: 'utf8' })
      const older = files.split(/\r?\n/).filter(file => validFile.test(file) && file !== pointer.file)
      if (older.length > 1) throw new Error('Multiple prior snapshot files are retained in HEAD.')
      retainedFile = older[0]
      retainedBytes = retainedFile ? committed('frontend/public/data/' + retainedFile, root) : null
      if (retainedFile && (!retainedBytes || retainedFile !== 'snapshot.' + sha256(retainedBytes) + '.json')) {
        throw new Error('Retained snapshot payload is missing or has the wrong hash.')
      }
    }
    await atomicWrite(join(directory, pointer.file), bytes)
    if (retainedFile) await atomicWrite(join(directory, retainedFile), retainedBytes)
    await atomicWrite(join(directory, 'version.json'), JSON.stringify(pointer) + '\n')
    for (const file of await readdir(directory)) {
      if (validFile.test(file) && file !== pointer.file && file !== retainedFile) await rm(join(directory, file))
    }
  }
  return { pointer, changes, dryRun }
}

async function main(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (Object.hasOwn(args, flag)) throw new Error('Duplicate snapshot export option.')
    if (['--dry-run', '--force', '--allow-empty'].includes(flag)) args[flag] = true
    else if (['--from-file', '--url', '--since'].includes(flag) && argv[i + 1] && !argv[i + 1].startsWith('--')) args[flag] = argv[++i]
    else throw new Error('Unknown or incomplete snapshot export option.')
  }
  if (args['--from-file'] && args['--url']) throw new Error('Choose only one snapshot source.')
  let raw
  if (args['--from-file']) raw = await readFile(args['--from-file'], 'utf8')
  else {
    if (!timestamp(args['--since'])) throw new Error('Network export requires --since with a valid publication timestamp.')
    const endpoint = new URL(args['--url'] ?? publicSource)
    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search ||
        endpoint.hash || endpoint.pathname !== '/snapshots/campus.json') throw new Error('Use the credential-free public snapshot endpoint URL.')
    const response = await fetch(endpoint, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error(`Snapshot source returned HTTP ${response.status}.`)
    raw = await response.text()
  }
  const result = await exportSnapshot(JSON.parse(raw), {
    since: args['--since'], dryRun: args['--dry-run'], force: args['--force'], allowEmpty: args['--allow-empty'],
  })
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    // JSON parser errors may include source text. Never echo a malformed payload.
    console.error(error instanceof SyntaxError ? 'Invalid snapshot JSON.' : error.message)
    process.exitCode = 1
  })
}
