/** Cloudflare builds only: replaces the committed public data with what the
 * admins have approved, so Publish needs no computer. Any doubt stops the build,
 * and the site that is already live stays up. */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { encodeSnapshot, publicSource, validateSnapshot } from './export_snapshot.mjs'

const names = ['schedule', 'closures', 'menus', 'posters']
const content = snapshot => names.map(name => [snapshot[name].meta, snapshot[name].data])
const isEmpty = snapshot => !snapshot.schedule.data.length && !Object.keys(snapshot.menus.data).length

async function get(origin, path) {
  const response = await fetch(new URL(path, origin), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) })
  // A missing static file answers 200 with the app page, so check the type too.
  if (!response.ok || !/json/.test(response.headers.get('Content-Type') || '')) throw new Error(`${path} answered ${response.status} without data.`)
  return response.text()
}

function readRelease(pointer, bytes) {
  if (pointer?.schemaVersion !== 1 || !Number.isSafeInteger(pointer.sequence) || pointer.sequence < 1 ||
      pointer.file !== 'snapshot.' + pointer.hash + '.json' ||
      createHash('sha256').update(bytes).digest('hex') !== pointer.hash) throw new Error('A published snapshot is damaged.')
  return { pointer, bytes, snapshot: validateSnapshot(JSON.parse(bytes)) }
}

export async function refreshSnapshot({ origin = new URL(publicSource).origin, directory = new URL('../public/data/', import.meta.url) } = {}) {
  const local = JSON.parse(await readFile(new URL('version.json', directory), 'utf8'))
  const committed = readRelease(local, await readFile(new URL(local.file, directory), 'utf8'))
  const remote = JSON.parse(await get(origin, '/data/version.json'))
  if (!/^snapshot\.[a-f0-9]{64}\.json$/.test(remote?.file)) throw new Error('The live snapshot pointer is damaged.')
  const live = readRelease(remote, await get(origin, '/data/' + remote.file))
  // Uncached, unlike /snapshots/campus.json: it already holds this publish.
  const approved = validateSnapshot(JSON.parse(await get(origin, '/api/public-data')))

  const base = committed.pointer.sequence > live.pointer.sequence ? committed : live
  let next = base
  if (approved.schedule.version > base.snapshot.schedule.version || !isDeepStrictEqual(content(approved), content(base.snapshot))) {
    if (isEmpty(approved) && !approved.schedule.meta.off && !isEmpty(base.snapshot)) {
      throw new Error('Every event and menu has disappeared. If that is intended, turn the schedule off in Settings and publish again.')
    }
    next = encodeSnapshot(approved, base.pointer.sequence + 1)
    if (isEmpty(approved)) next.pointer.allowEmpty = true
  }
  // Phones that read the previous pointer a moment ago can still fetch its file.
  for (const { pointer, bytes } of [live, next]) await writeFile(new URL(pointer.file, directory), bytes)
  await writeFile(new URL('version.json', directory), JSON.stringify(next.pointer) + '\n')
  return { sequence: next.pointer.sequence, changed: next !== base }
}
