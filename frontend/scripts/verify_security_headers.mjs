// The built pages must stay runnable under the published security headers.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const assets = new URL('../.cloudflare/output/v1/workers/default/assets/', import.meta.url)
const read = async name => (await readFile(new URL(name, assets), 'utf8')).replace(/\r\n?/g, '\n')
const headers = await read('_headers')
const policies = headers.match(/^\s+Content-Security-Policy:.*$/gm) ?? []
assert.equal(policies.length, 1, 'expected exactly one Content-Security-Policy')
const policy = policies[0]
const script = /script-src ([^;]+)/.exec(policy)[1]
assert.ok(!/unsafe-inline|unsafe-eval|https?:|\*/.test(script), 'script-src was loosened')

for (const page of ['index.html', '_admin-console.html']) {
  const html = await read(page)
  for (const [, code] of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    const hash = `'sha256-${createHash('sha256').update(code).digest('base64')}'`
    assert.ok(script.includes(hash), `${page}: add ${hash} to script-src in public/_headers`)
  }
}
for (const required of ["frame-ancestors 'none'", "object-src 'none'", "connect-src 'self'"]) assert.ok(policy.includes(required), required)
assert.match(headers, /Permissions-Policy: geolocation=\(self\)/)
assert.match(headers, /X-Content-Type-Options: nosniff/)
console.log('PASS: security headers cover every inline script in the built pages')
