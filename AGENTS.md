# SSN Campus Navigator

The app runs as a React/Vite PWA and API on Cloudflare Workers. The same deployment serves the public UI and the separate /admin entry. D1 holds runtime records. See README.md and docs/CLOUDFLARE.md for setup, commands, and recovery.

## Production constraints

This production college application is static-first and runs entirely on free tiers. Core navigation must never depend on a Worker. Reserve Worker calls for admin, feedback and minimal analytics. Never add paid services or extra hosting accounts. Keep secrets out of the repository and keep docs/CAPACITY.md accurate.

## Work in the right part of the repository

- frontend/worker/index.js routes the API. worker/schema.sql defines D1 data. Keep admin authentication, role checks, private fields, and safe upload validation in the Worker. Never put keys in public files or VITE_ variables.
- frontend/src/data/dataClient.js reads one published snapshot and keeps the last good copy in IndexedDB. The separately cached baked graph is not polled. Closures update independently of graph data.
- frontend/src/pages/Home.jsx, components/MapView.jsx, and hooks/ own the navigation UI. src/offline/offlineRouter.js is shared by the Worker and browser. Do not rewrite the graph or renumber nodes casually.
- backend/ contains graph survey inputs, Python graph utilities, and the Python routing reference used for parity. No Python service runs in production.
- Earlier design, phase-merge, and audit reports describe point-in-time deployments. Verify the code before applying old instructions.

## Checks

Before every commit, run these gates:

- From frontend: `npm run build:cloudflare`, `npm run test:cloudflare`, `node scripts/verify_pwa.mjs`, and the full `npm run test:parity` with Python available as `python3`. Expect zero parity mismatches.
- From the repository root: `python backend/scripts/route_quality_test.py 200`. Expect 400 passing routes.
- After the Cloudflare build, from frontend: `node scripts/verify_network_budget.mjs`. Use Node 26 and Playwright 1.65.1. Install Playwright in a separate tools folder and set `PLAYWRIGHT_MODULE_PATH` to the installed `playwright` package directory. The test uses local Chrome by default. If using Playwright's bundled Chromium, install it first and set `PLAYWRIGHT_CHROMIUM_CHANNEL=chromium`.

In `frontend/scripts/network-budget.json`, keep the measured ceilings separate from the targets. When moving snapshots to static files, update the measured snapshot paths and tighten each ceiling as its target is reached.

Run `npm run lint` for frontend changes. If graph or location sources change, run `python backend/scripts/bake_static_data.py` and its `--check` mode.

### Windows PowerShell gate setup

On the verified Windows machine, run this in each Codex shell before starting the gates:

```powershell
$env:Path = 'C:\msys64\ucrt64\bin;' + $env:Path
Remove-Item Env:VIRTUAL_ENV,Env:PYTHONHOME,Env:PYTHONPATH -ErrorAction SilentlyContinue
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PLAYWRIGHT_MODULE_PATH = 'D:\Downloads\measurement-scripts\node_modules\playwright'
```

The parity script launches `python3` by name. Putting MSYS2 UCRT64 first bypasses the WindowsApps alias and selects the verified 64-bit Python 3.12 interpreter. Clearing inherited Python overrides removes interference from settings such as SUMO's `PYTHONPATH`. Use `npm.cmd` for npm commands and `python3 backend/scripts/route_quality_test.py 200` from the root. The Playwright path is machine-specific and points to a package installed outside the repository.

Keep IndexedDB keys and route response shapes compatible. Keep the admin shell out of visitor precaching. Do not touch production records to test destructive paths. Use isolated SQLite or local D1 fixtures.
