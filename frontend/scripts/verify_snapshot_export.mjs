import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { publicData } from '../worker/snapshots.js'
import { publicEventStatus, scheduleQuery, serializeEvent, venues } from '../worker/events.js'
import { encodeSnapshot, exportSnapshot, validateSnapshot } from './export_snapshot.mjs'
import { verifyReleaseSnapshot } from './verify_release_snapshot.mjs'

const version = Date.parse('2026-11-29T08:00:00.000Z')
const approved = {
  id: 'example-event', status: publicEventStatus, owner: 'private-person',
  data: JSON.stringify({
    name: 'Example event', date: '2026-11-30', location_id: 'cse-block',
    contact_info: 'private-contact', review_notes: 'private-review',
  }),
}
const draft = { ...approved, id: 'private-draft', status: 'pending' }
const db = {
  prepare(sql) { return { sql, bind() { return this } } },
  async batch(statements) {
    assert.equal(statements[1].sql, scheduleQuery)
    return [[{ version }], [approved, draft].filter(row => row.status === publicEventStatus), [], []]
      .map(results => ({ results }))
  },
}
const source = await publicData(db)
assert.equal(validateSnapshot(source).schedule.data.length, 1)
assert.equal(source.schedule.data[0].contact_info, undefined)
for (const location_id of venues.keys()) {
  const value = structuredClone(source)
  value.schedule.data[0] = serializeEvent({ ...approved, data: JSON.stringify({ ...JSON.parse(approved.data), location_id }) })
  assert.equal(validateSnapshot(value).schedule.data[0].location.id, location_id)
}
const invalid = [
  value => { value.schedule.data[0].status = draft.status },
  value => { value.schedule.data[0].contact_info = 'private' },
  value => { value.schedule.data[0].created_by = 'private-person' },
  value => { value.schedule.data[0].location.admin_id = 'private-person' },
  value => { value.schedule.meta.access_token = 'private' },
  value => { value.audit = [{ actor_username: 'private' }] },
  value => { value.posters.data.push({ event_id: draft.id, poster_url: '', photo_urls: [] }) },
]
for (const inject of invalid) {
  const sample = structuredClone(source)
  inject(sample)
  assert.throws(() => validateSnapshot(sample), /allowlist|inconsistent/)
}

const sourcePath = '/snapshots/campus.json'
const sourceRequests = []
const server = createServer((request, response) => {
  sourceRequests.push([request.method, request.url])
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' })
  response.end(JSON.stringify(source))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  const script = fileURLToPath(new URL('./export_snapshot.mjs', import.meta.url))
  const url = 'http://127.0.0.1:' + server.address().port + sourcePath
  const result = await new Promise(resolve => {
    execFile(process.execPath, [script, '--url', url, '--since', source.schedule.updated_at, '--dry-run'],
      (error, stdout, stderr) => resolve({ code: error?.code, stdout, stderr }))
  })
  assert.deepEqual(sourceRequests, [['GET', sourcePath]], 'A network export reads the endpoint once')
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /Snapshot is stale/)
} finally {
  await new Promise(resolve => server.close(resolve))
}

const root = await mkdtemp(join(tmpdir(), 'ssn-snapshot-export-'))
const directory = join(root, 'frontend', 'public', 'data')
const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
const commit = () => {
  git('add', '--all')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture')
}
try {
  git('init', '-q')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'Initial')
  await mkdir(directory, { recursive: true })
  const options = { root, directory }
  const first = await exportSnapshot(source, { ...options, dryRun: true })
  assert.equal(first.pointer.sequence, 1)
  assert.deepEqual(await readdir(directory), [])
  await assert.rejects(exportSnapshot(source, { ...options, since: source.schedule.updated_at }), /stale/)
  const written = await exportSnapshot(source, options)
  assert.equal(written.pointer.hash, first.pointer.hash)
  const assetDir = pathToFileURL(directory + '/')
  const pointerPath = join(directory, 'version.json')
  assert.deepEqual(await verifyReleaseSnapshot(assetDir), written.pointer)
  await writeFile(pointerPath, JSON.stringify({ ...written.pointer, source: 'bootstrap' }))
  await assert.rejects(verifyReleaseSnapshot(assetDir), /Bootstrap or fixture/)
  const testOnly = structuredClone(source)
  testOnly.schedule.data[0].id = 'local-fixture-event'
  testOnly.schedule.meta.qr_ids = ['local-fixture-event']
  const testAsset = encodeSnapshot(testOnly, 1)
  await writeFile(join(directory, testAsset.pointer.file), testAsset.bytes)
  await writeFile(pointerPath, JSON.stringify(testAsset.pointer))
  await assert.rejects(verifyReleaseSnapshot(assetDir), /reserved fixture/)
  await rm(join(directory, testAsset.pointer.file))
  await writeFile(pointerPath, JSON.stringify(written.pointer))
  commit()
  await assert.rejects(exportSnapshot(source, options), /No public content changed/)
  const repeat = await exportSnapshot(source, { ...options, force: true, dryRun: true })
  assert.equal(repeat.pointer.sequence, 2)
  assert.equal(repeat.pointer.hash, first.pointer.hash)
  const changed = structuredClone(source)
  changed.schedule.data[0].name = 'Renamed'
  const second = await exportSnapshot(changed, options)
  assert.equal(second.pointer.sequence, 2)
  assert.equal(second.changes.events.changed, 1)
  commit()
  const republished = await exportSnapshot(changed, { ...options, force: true })
  assert.equal(republished.pointer.sequence, 3)
  assert.equal(republished.pointer.hash, second.pointer.hash)
  assert.deepEqual((await readdir(directory)).sort(), ['version.json', first.pointer.file, second.pointer.file].sort())
  commit()
  changed.closures.data[0].closed = true
  const third = await exportSnapshot(changed, options)
  assert.equal(third.pointer.sequence, 4)
  assert.equal(third.changes.closures.changed, 1)
  assert.deepEqual((await readdir(directory)).sort(), ['version.json', second.pointer.file, third.pointer.file].sort())
  const empty = structuredClone(source)
  empty.schedule.data = []
  empty.schedule.meta.qr_ids = []
  const emptyFile = encodeSnapshot(empty, 4)
  await writeFile(join(directory, emptyFile.pointer.file), emptyFile.bytes)
  await writeFile(pointerPath, JSON.stringify(emptyFile.pointer))
  await assert.rejects(verifyReleaseSnapshot(assetDir), /Empty release/)
  await assert.rejects(exportSnapshot(empty, options), /no events or menus/)
  const emptyExport = await exportSnapshot(empty, { ...options, allowEmpty: true })
  assert.equal((await verifyReleaseSnapshot(assetDir)).allowEmpty, true)
  assert.equal(emptyExport.pointer.allowEmpty, true)
  console.log('PASS: release guard accepts a serializer-produced export, rejects bootstrap, and requires a recorded allow-empty opt-in.')
  console.log('PASS: public field allowlist, stale export refusal, deterministic hashes, dry run, monotonic sequence and retention of two snapshots.')
} finally {
  await rm(root, { recursive: true, force: true })
}
