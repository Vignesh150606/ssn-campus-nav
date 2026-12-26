// One-step publishing: what a Cloudflare build does with the approved data.
// A local server stands in for the live site; every doubtful case must stop the
// build and leave the committed files exactly as they were.
import assert from 'node:assert/strict'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicEventStatus, venues } from '../worker/events.js'
import { encodeSnapshot } from './export_snapshot.mjs'
import { refreshSnapshot } from './refresh_snapshot.mjs'
import { verifyReleaseSnapshot } from './verify_release_snapshot.mjs'

const source = new URL('../public/data/', import.meta.url)
const committedPointer = JSON.parse(await readFile(new URL('version.json', source), 'utf8'))
const committed = JSON.parse(await readFile(new URL(committedPointer.file, source), 'utf8'))
const at = (snapshot, time) => {
  for (const view of Object.values(snapshot)) Object.assign(view, { version: time, updated_at: new Date(time).toISOString() })
  return snapshot
}
const T = committed.schedule.version + 1000
const withEvent = (time, name = 'Robotics') => {
  const next = at(structuredClone(committed), time)
  next.schedule.data = [{ id: 'robotics-1', name, status: publicEventStatus, date: '2027-03-05', location_id: 'cse-block', location: venues.get('cse-block') }]
  next.schedule.meta.qr_ids = ['robotics-1']
  return next
}
const release = (snapshot, sequence, extra = {}) => {
  const { bytes, pointer } = encodeSnapshot(snapshot, sequence)
  return { bytes, pointer: { ...pointer, ...extra } }
}

// After any change in the Cloudflare dashboard, a deploy without --force stops to
// ask a question nobody is there to answer, and Publish silently does nothing.
const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.match(scripts['deploy:cloudflare'], /^cf deploy .*--force\b/)

let site
const server = createServer((request, response) => {
  const send = (status, body, type = 'application/json') => response.writeHead(status, { 'Content-Type': type }).end(body)
  if (request.method !== 'GET') return send(405, '')
  if (request.url === '/api/public-data') return site.api ? send(...site.api) : send(200, JSON.stringify(site.approved))
  if (request.url === '/data/version.json') return site.noPointer ? send(200, '<html>', 'text/html') : send(200, JSON.stringify(site.live.pointer))
  if (request.url === '/data/' + site.live.pointer.file) return send(200, site.tampered || site.live.bytes)
  send(200, '<html>', 'text/html')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const root = await mkdtemp(join(tmpdir(), 'campus-publish-'))
let run = 0
async function build(next) {
  site = next
  const folder = join(root, String(++run))
  await cp(source, folder, { recursive: true })
  const directory = pathToFileURL(folder + '/')
  const files = async () => Object.fromEntries(await Promise.all((await readdir(folder)).map(async name => [name, await readFile(join(folder, name), 'utf8')])))
  const before = await files()
  try {
    const result = await refreshSnapshot({ origin, directory })
    const pointer = await verifyReleaseSnapshot(directory)
    return { result, pointer, files: await files(), shipped: JSON.parse(await readFile(new URL(pointer.file, directory), 'utf8')) }
  } catch (error) {
    assert.deepEqual(await files(), before, 'A stopped build must not change any file')
    throw error
  }
}

try {
  const empty = release(committed, 7, { allowEmpty: true })
  const first = await build({ live: empty, approved: withEvent(T) })
  assert.deepEqual(first.result, { sequence: 8, changed: true })
  assert.equal(first.shipped.schedule.data[0].name, 'Robotics')
  assert.ok(first.files[empty.pointer.file], 'The previous file stays for phones that just read the old pointer')

  const live = release(withEvent(T), 8)
  const same = await build({ live, approved: withEvent(T) })
  assert.deepEqual([same.result, same.pointer], [{ sequence: 8, changed: false }, live.pointer], 'A code push must not roll public data back to the committed copy')

  const closed = withEvent(T + 5000)
  closed.closures.data[0].closed = true
  const road = await build({ live, approved: closed })
  assert.equal(road.result.sequence, 9)
  assert.equal(road.shipped.closures.data[0].closed, true)

  // A hand-published copy with a higher number than the live one wins.
  const older = release(withEvent(T), 1)
  assert.equal((await build({ live: older, approved: withEvent(T + 1) })).result.sequence, committedPointer.sequence + 1)

  const off = at(structuredClone(committed), T + 9000)
  off.schedule.meta.off = true
  assert.equal((await build({ live, approved: off })).shipped.schedule.meta.off, true)

  const leaky = withEvent(T + 1)
  leaky.schedule.data[0].contact_info = 'private'
  for (const [name, change, message] of [
    ['every event vanished', { approved: at(structuredClone(committed), T + 9000) }, /has disappeared/],
    ['Worker over its quota', { api: [429, '{}'] }, /answered 429/],
    ['Worker error page', { api: [200, '<html>', 'text/html'] }, /without data/],
    ['private field', { approved: leaky }, /allowlist/],
    ['live pointer missing', { noPointer: true }, /without data/],
    ['live payload changed', { tampered: live.bytes + ' ' }, /damaged/],
  ]) await assert.rejects(build({ live, approved: withEvent(T + 1), ...change }), message, name)
  console.log('PASS: a build ships approved data with the next number, keeps live data on code pushes, and stops on six kinds of bad data.')
} finally {
  server.close()
  await rm(root, { recursive: true, force: true })
}
