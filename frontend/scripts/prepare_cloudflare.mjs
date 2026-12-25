import { copyFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { refreshSnapshot } from './refresh_snapshot.mjs'
import { verifyReleaseSnapshot } from './verify_release_snapshot.mjs'

const cli = fileURLToPath(new URL('../node_modules/cf/bin/cf', import.meta.url))
const dev = process.argv[2] === 'dev'
// Cloudflare sets WORKERS_CI on its own builds, so local builds use the committed data.
if (!dev && process.env.WORKERS_CI === '1') console.log('Public data:', await refreshSnapshot())
if (!dev) await verifyReleaseSnapshot()
const args = dev ? ['dev', ...process.argv.slice(3)] : ['build', '--mode', 'production']
const build = spawnSync(process.execPath, [cli, ...args], {
  env: { ...process.env, SSN_CLOUDFLARE_BUILD: '1' },
  stdio: 'inherit',
})
if (build.error) throw build.error
if (build.status !== 0) process.exit(build.status ?? 1)
if (dev) process.exit(0)

// Keep the rewrite target outside /admin/* and out of visitor precaching.
const assets = new URL('../.cloudflare/output/v1/workers/default/assets/', import.meta.url)
const entry = new URL('admin/index.html', assets)
if (!existsSync(entry)) throw new Error('The Cloudflare build did not include the admin entry.')
copyFileSync(entry, new URL('_admin-console.html', assets))
