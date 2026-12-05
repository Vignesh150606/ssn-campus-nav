import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { validateSnapshot } from './export_snapshot.mjs'

const dataDir = new URL('../public/data/', import.meta.url)
const marker = /(?:^|[-_])(?:fixture|bootstrap)(?:$|[-_])/i

export async function verifyReleaseSnapshot(directory = dataDir) {
  const pointer = JSON.parse(await readFile(new URL('version.json', directory), 'utf8'))
  if (!pointer || pointer.schemaVersion !== 1 || !Number.isSafeInteger(pointer.sequence) || pointer.sequence < 1 ||
      typeof pointer.hash !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.hash) ||
      pointer.file !== 'snapshot.' + pointer.hash + '.json') throw new Error('Invalid static snapshot pointer.')
  if (pointer.source !== undefined && pointer.source !== 'published') {
    throw new Error('Bootstrap or fixture data cannot ship. Export a real publication before building.')
  }
  if (pointer.allowEmpty !== undefined && pointer.allowEmpty !== true) throw new Error('Invalid allowEmpty publication flag.')
  const bytes = await readFile(new URL(pointer.file, directory))
  if (createHash('sha256').update(bytes).digest('hex') !== pointer.hash) throw new Error('Release snapshot hash does not match.')
  const data = validateSnapshot(JSON.parse(bytes))
  if (pointer.generatedAt !== data.schedule.updated_at) throw new Error('Release snapshot revision does not match.')
  const menus = Object.values(data.menus.data).flatMap(Object.values)
  if ([...data.schedule.data, ...menus].some(row => marker.test(row.id))) {
    throw new Error('Snapshot contains a reserved fixture or bootstrap record ID.')
  }
  if (!data.schedule.data.length && !menus.length && pointer.allowEmpty !== true && !data.schedule.meta.off) {
    throw new Error('Empty release requires an explicit export with --allow-empty.')
  }
  return pointer
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const pointer = await verifyReleaseSnapshot()
    console.log('PASS: release snapshot sequence ' + pointer.sequence + ' passed the public allowlist and integrity checks.')
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid release snapshot JSON.' : error.message)
    process.exitCode = 1
  }
}
