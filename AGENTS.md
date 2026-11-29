# SSN Campus Navigator

The app runs as a React/Vite PWA and API on Cloudflare Workers. The same deployment serves the public UI and the separate /admin entry. D1 holds runtime records. See README.md and docs/CLOUDFLARE.md for setup, commands, and recovery.

## Work in the right part of the repository

- frontend/worker/index.js routes the API. worker/schema.sql defines D1 data. Keep admin authentication, role checks, private fields, and safe upload validation in the Worker. Never put keys in public files or VITE_ variables.
- frontend/src/data/dataClient.js reads one published snapshot and keeps the last good copy in IndexedDB. The separately cached baked graph is not polled. Closures update independently of graph data.
- frontend/src/pages/Home.jsx, components/MapView.jsx, and hooks/ own the navigation UI. src/offline/offlineRouter.js is shared by the Worker and browser. Do not rewrite the graph or renumber nodes casually.
- backend/ contains graph survey inputs, Python graph utilities, and the Python routing reference used for parity. No Python service runs in production.
- Earlier design, phase-merge, and audit reports describe point-in-time deployments. Verify the code before applying old instructions.

## Checks

From frontend: npm run lint, npm run test:cloudflare, node scripts/verify_pwa.mjs, npm run build:cloudflare. For routing changes, run npm run test:parity and python backend/scripts/route_quality_test.py. If graph or location source files change, run python backend/scripts/bake_static_data.py and its --check mode.

Keep IndexedDB keys and route response shapes compatible. Keep the admin shell out of visitor precaching. Do not touch production records to test destructive paths. Use isolated SQLite or local D1 fixtures.
