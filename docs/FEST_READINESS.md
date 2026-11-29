# Fest readiness and recovery

## Before opening the gates

1. Run the checks in [AGENTS.md](../AGENTS.md). Use isolated data for approval, deletion, closure, and outage tests.
2. Ask a staff member to verify approved events, venues, and times from a visitor view on a phone. Generate and scan event QR codes on the current campus domain before printing.
3. Verify that search and a campus route work after reopening the installed app offline. Walk a route with live GPS and check the route again after the phone is locked and unlocked. Check an already-viewed map area and an area with uncached tiles.
4. Check publication and rollback against [Cloudflare operations](CLOUDFLARE.md). Leave automatic visitor analytics disabled unless collection is intentionally enabled in both the build and Worker.

## Publish and verify

Use the separate `/admin` entry to approve events or update closures and menus. **Publish public data** advances the public snapshot revision and clears the cached copy at the current Cloudflare location. From `frontend/`, run `node scripts/check_public_snapshots.mjs <origin>/snapshots` to inspect the public bundle. Contact details and unapproved events are excluded from the public schedule.

Allow for the Worker's 60-second snapshot cache and the client's next refresh on a visible, online tab. Offline clients retain their last good copy. Check the published revision before troubleshooting a phone's cache.

## During an outage

- Baked and saved campus data provide local search and routing. The last good snapshot can provide the schedule, menus, and road status. Fresh visitors may lack current schedule data when the Worker is unavailable.
- Keep the public map usable without tiles. The PWA can reuse eligible tiles already viewed, subject to cache lifetime and eviction. Do not load-test or prefetch whole map regions from the public tile server. See the [OpenStreetMap tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
- If D1 has the expected records and the public view lags, check publication and cache expiry. Keep retries bounded.
- For release recovery, use the known-good Worker version and its matching baked assets. A code rollback leaves D1 writes intact. Keep private recovery exports outside Git and verify any data restore on an isolated database first.
