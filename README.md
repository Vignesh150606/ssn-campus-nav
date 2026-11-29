# SSN Campus Navigator

A walking navigation PWA for SSN College of Engineering, Chennai. Visitors can search campus buildings, scan event QR codes, view the fest schedule, and get directions. Route calculation runs on the device.

## Architecture

- Cloudflare Workers Static Assets serve the React/Vite visitor PWA and the independent /admin entry.
- The same Worker serves /api, /snapshots, and /media. D1 stores admins, sessions, events, road status, menus, images, audit entries, and route feedback. No separate API host is required.
- The graph and venues ship with the static build. IndexedDB and the service worker keep previously loaded campus data available offline.
- The Worker publishes one public snapshot for schedule, road status, menus, and posters. Its edge cache lasts up to 60 seconds. Visible clients keep their existing subscriptions and retain the last good snapshot during an outage.
- Leaflet displays OpenStreetMap tiles. Previously viewed campus tiles can be available offline.

## Develop and deploy

Use Node.js 22.18 or later and run from frontend:

```sh
npm ci
npm run test:cloudflare
node scripts/verify_pwa.mjs
npm run lint
npm run build:cloudflare
npm run deploy:cloudflare
```

Open the [Cloudflare deployment](https://campus-nav.ssn-campus-nav.workers.dev). Use /admin for event approval, closures, menus, and feedback. The generated Admin access key works in the login form. Super Admin can create Fest Admin accounts and revoke or replace their keys. Save generated keys privately. They are only shown once.

The schema lives in frontend/worker/schema.sql. Apply it to the selected D1 database before deploying a new environment. For local development, apply the same schema to the local binding and run npm run dev:cloudflare. See [the Cloudflare operations guide](docs/CLOUDFLARE.md) for commands and limits.

## Campus data

The surveyed graph, location metadata, and bootstrap road geometry live in backend/data. After changing them, run python backend/scripts/bake_static_data.py and the routing checks. The Worker and offline router use the same baked campus data. Admin closures update D1 and are picked up without downloading a new graph.

Event QR codes are generated at /api/events/{event_id}/qr. Generate or reprint codes from the Cloudflare deployment so they link to the right host.

Earlier architecture and audit documents in Git history describe previous deployments.
