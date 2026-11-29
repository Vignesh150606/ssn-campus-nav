import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { digest, newKey, username } from '../worker/auth.js'

const id = 'e08697f3-5210-418f-9f20-a67af9e1c000'
const name = username(process.argv[2] || 'campus-admin')
const key = newKey()
const privateOutput = new URL('../../backups/', import.meta.url)
const credentials = new URL('cloudflare-admin-key.txt', privateOutput)
mkdirSync(privateOutput, { recursive: true })
// Reserve this recovery file before inserting a digest. Never overwrite a
// previously issued key or print one to the terminal.
writeFileSync(credentials, `Username: ${name}\nAccess key: ${key}\n`, { mode: 0o600, flag: 'wx' })

const body = JSON.stringify({
  sql: `INSERT INTO admins (id,username,role,key_hash)
    SELECT ?,?,'superadmin',? WHERE NOT EXISTS (SELECT 1 FROM admins WHERE role='superadmin')
    RETURNING username`,
  params: [crypto.randomUUID(), name, await digest(key)],
})
const result = spawnSync(process.execPath, [
  fileURLToPath(new URL('../node_modules/cf/bin/cf', import.meta.url)),
  'd1', 'raw', id, '--body', body,
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
if (result.error || result.status !== 0 || !result.stdout.includes(JSON.stringify(name))) {
  throw new Error('The insert could not be confirmed. Check D1 before retrying and inspect the private file only if this account was created.')
}
console.log(`Created ${name}. The key is in the private, gitignored backups/cloudflare-admin-key.txt file.`)
