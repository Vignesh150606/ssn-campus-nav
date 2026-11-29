# Cloudflare operations

Run from frontend. The D1 database ID and Worker name are in cloudflare.config.ts. D1 uses the same schema locally and remotely.

## Initialize or verify the database

Wrap the SQL in a JSON request, then apply it once to the intended database. The schema is safe to rerun on the same version.

```powershell
$targetDb = '<D1 database ID from cloudflare.config.ts>'
$schemaBody = @{ sql = Get-Content worker/schema.sql -Raw } | ConvertTo-Json -Compress
npx cf d1 raw $targetDb --local --body $schemaBody
npm run dev:cloudflare
```

Omit --local only when applying the schema to the intended live database. Use a migration for later schema changes instead of editing an already deployed CREATE TABLE statement.

## Admin access

The first Super Admin needs explicit owner authorization. The CLI helper scripts/provision_cloudflare_admin.mjs issues a random access key, stores only its digest in D1, and writes the key to backups/cloudflare-admin-key.txt, which Git ignores. After moving the key to a password manager, remove that private local copy. The helper refuses to overwrite an existing key file or create a second initial Super Admin.

An admin can create coordinator accounts, issue replacement keys, review feedback, close/reopen roads, and approve events. Public data excludes contact details and unapproved events. Writes update the public snapshot revision as part of the database transaction. Publish public data advances the revision and clears the current data center's cached copy. Other data centers can serve the previous copy for up to 60 seconds.

Follow [Publishing](PUBLISHING.md) to export the approved revision and build the visitor release. The legacy Worker bundle remains available for the exporter and older clients during the transition.

## Limits and rollback

Cloudflare Workers Free limits dynamic requests to 100,000 per day and CPU to 10 ms per request. The current client's version polling is static. Legacy snapshot reads, QR, media and admin requests use quota. Test expected event-day traffic before cutover. Uploaded images are limited to 1 MiB each and use D1 storage. Visitor analytics is off by default.

The Cloudflare URL has its own offline storage and service worker. Printed QR codes and installed PWAs on the old domain retain that origin. Replace printed QR codes or arrange a tested redirect before retiring the old hostname. Check the current Worker version before rollback. Reverting code does not roll back database writes.
