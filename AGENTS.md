# SSN Campus Navigator — agent context

Single source of project context for AI coding agents. Keep it short; put detail in `docs/` and link it.

## Purpose and hard constraints

- Production college app (SSN College of Engineering, Chennai) used at the Invente fest. Installable React/Vite PWA with Leaflet + leaflet-rotate. Routing is Dijkstra on a KML-derived walkway graph and runs on the visitor's device (`frontend/src/offline/offlineRouter.js`).
- Free tiers only. The college will never pay. No paid plans, no extra accounts to get around limits.
- Target: about 20,000 visitors on fest day, 3 sessions each, a 4–5 hour peak inside one UTC day.
- Core navigation is static-first and must work with zero Worker calls. The free Worker quota is 100,000 requests per day and resets at 00:00 UTC (05:30 IST). Over quota, Worker-first paths fail (429 / Error 1027). Static asset requests are free. Limits and sources: [docs/CAPACITY.md](docs/CAPACITY.md). Re-check them against Cloudflare docs before restating them as current.
- The capacity model is an estimate. Session length, sessions per user, peak share and QR/media rates are unmeasured. Real-phone and real-quota behaviour is untested. Never present model output as measured fact.

## Stack and architecture

- Cloudflare static assets + one Worker (`frontend/worker/`) + D1. No other hosting, database, storage, or image service.
- `frontend/cloudflare.config.ts`: `htmlHandling: none`, `notFoundHandling: single-page-application`, `runWorkerFirst: /api, /api/*, /snapshots/*, /media/*`. Everything else is static and never invokes the Worker.
- Public data (approved events, menus, closure overrides) is published as immutable `/data/snapshot.<hash>.json` plus a small `/data/version.json` pointer `{sequence, hash, file, generatedAt, schemaVersion}`. The client polls the pointer (static, about every 120 s with ±20% jitter) and downloads a snapshot only when the hash changes. Admin edits live in D1 and reach visitors only through a Cloudflare build, which collects approved data ([docs/PUBLISHING.md](docs/PUBLISHING.md)).
- The Worker serves only: the admin API (including printable QR downloads), event QR codes and event/menu media for older clients, optional analytics, the legacy `/snapshots/campus.json` (kept for old clients, remove per [docs/ROADMAP.md](docs/ROADMAP.md)), and a `GET /api/route` compatibility endpoint. The visitor client does not call `/api/route`.
- Refresh scheduler (`frontend/src/data/dataClient.js`): one shared cross-tab `nextAllowedAt` (Web Locks, IndexedDB-transaction fallback), deadline clamp, exponential backoff (stop after 3 consecutive failures until next open), no fetching in hidden or offline tabs, manual retry at most once per 30 s, "Update ready" applied on the next idle foreground, never a reload mid-navigation.
- Release guard `frontend/scripts/verify_release_snapshot.mjs` fails the build if the committed snapshot is a bootstrap or fixture, fails the allowlist validator, or is empty without an explicit flag.
- Basemap: self-hosted pre-rendered tiles in `frontend/public/tiles/{z}/{x}/{y}` (226 PNG tiles of 512 px for a 256 CSS px layer, zoom 15–18, campus box 12.7455–12.7570 N, 80.1860–80.2070 E, about 1.76 MB). Rendered offline from saved OSM data (ODbL) plus KML layers by `frontend/scripts/render_tiles.mjs`. The map is bounded to the campus. Sources, palette and label rules are described in [tools/basemap/README.md](tools/basemap/README.md). Four Latin WOFF2 fonts are self-hosted (OFL licence files in `frontend/public/fonts/`).
- Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md).

## Repo map

| Path | What is there |
| --- | --- |
| `frontend/src/` | Visitor and admin UI. `pages/Home.jsx`, `components/MapView.jsx`, `context/LocationProvider.jsx`, `hooks/`, `data/dataClient.js`, `routing/`, `offline/` |
| `frontend/worker/` | `index.js` (routing), `auth.js`, `events.js`, `media.js`, `snapshots.js`, `activity.js`, `http.js`, `schema.sql` (D1) |
| `frontend/public/` | `data/` (baked graph, locations, closures, `version.json`, snapshots), `tiles/`, `fonts/`, `_headers` |
| `frontend/scripts/` | Build, export and `verify_*.mjs` gate scripts, `network-budget.json` |
| `frontend/cloudflare.config.ts` | Worker name, D1 binding, assets config |
| `backend/` | Survey inputs (`data/`), Python graph tools (`scripts/`), Python router reference (`utils/router.py`). No Python runs in production |
| `scripts/routing_parity/` | JS vs Python router parity harness |
| `tools/basemap/` | OSM extract, survey layer, tile style, README |
| `docs/` | Architecture, decisions, roadmap, capacity, publishing, Cloudflare ops, fest checklist |

## Commands

Run from `frontend/` unless noted. Use `npm.cmd`, not `npm`, in PowerShell (the execution policy blocks `npm.ps1`). Node 22.23+, 24.22+ or 26.12+; gates were verified on Node 26 with Playwright 1.65.1.

```powershell
npm.cmd ci
npm.cmd run dev:cloudflare        # local Worker + D1 + assets (schema: docs/CLOUDFLARE.md)
npm.cmd run dev                   # Vite only
npm.cmd run lint
npm.cmd run build:cloudflare
npm.cmd run test:cloudflare
npm.cmd run test:parity           # full run, slow
npm.cmd run publish:snapshot      # export approved public data (see Publishing flow)
npm.cmd run deploy:cloudflare
```

Python graph tools, from the repo root: `python3 backend/scripts/bake_static_data.py` (then again with `--check`) after graph or location sources change; `python3 backend/scripts/validate_walkway_graph.py`.

### Checks

`npm.cmd run check` (from `frontend/`, after the gate setup below) builds and runs everything listed here except full parity, in about four minutes. `npm.cmd run check -- admin` runs only the checks whose name matches.

Before every commit that touches code:

1. Repo root: `python3 backend/scripts/route_quality_test.py 200` (expect 400/400).
2. `frontend/`: `npm.cmd run build:cloudflare`, `npm.cmd run test:cloudflare`. Full `npm.cmd run test:parity` (expect 0 mismatches) only under the Parity policy below.
3. `frontend/`: `node scripts/verify_pwa.mjs`, `node scripts/verify_release_snapshot.mjs`, `node scripts/verify_network_budget.mjs`. After a basemap change also `node scripts/render_tiles.mjs --check` and `node scripts/verify_basemap_contrast.mjs`.
4. Frontend changes also: `npm.cmd run lint`. After a change to `MapView.jsx`, `src/map/`, map CSS or a Leaflet version: `npm.cmd run test:map-motion` (needs Playwright).
5. After Ask Campus changes: `npm.cmd run test:campus-help` and `node scripts/verify_campus_help_ui.mjs` (needs Playwright and the Cloudflare build).
6. After schedule or event-page changes: `npm.cmd run test:instincts-archive` (needs Playwright and the Cloudflare build).
7. After menu or poster changes: `npm.cmd run test:static-menus` and `npm.cmd run test:static-posters` (same needs).
8. After admin console, admin Worker or snapshot-refresh changes: `npm.cmd run test:admin-entry` and `npm.cmd run test:event-freshness` (same needs).
9. After bottom-sheet, category, GPS or trip-start changes: `npm.cmd run test:sheet-scroll`, `npm.cmd run test:first-fix`, `npm.cmd run test:trip-origin` and `node scripts/verify_ui_overlays.mjs` (same needs).
    Compass, navigation or landscape changes also: `node scripts/verify_phone_walks.mjs`. Map data changes also: `node scripts/verify_route_paths.mjs`.
10. After changes to the schedule switch, event visibility or the public snapshot: `npm.cmd run test:schedule-switch` (same needs).
11. After changes to `index.html`, the admin entry or `public/_headers`: `npm.cmd run test:headers` (needs the Cloudflare build). `.github/workflows/checks.yml` runs the quick gates on pushes to `main` and on pull requests.

### Parity policy

Last full parity pass: routing commit `42bb8a0` (311,786 cases, 0 mismatches). Run full parity only when a file in the routing surface changes: `backend/utils/router.py`, `frontend/src/offline/offlineRouter.js`, `backend/data/walkway_graph.json`, `backend/data/road_segments.json`, `backend/data/locations.json`, `frontend/public/data/graph.json`, `scripts/routing_parity/`, `backend/scripts/{build_walkway_graph,route_quality_test}.py`, or the `baked-graph-consistency` block in `frontend/vite.config.js`. Otherwise run route quality (200), build, Worker tests, PWA, release guard and the network budget. Run full parity once before each release or merge to the production branch, never per commit during UI work, and record the commit it passed on here.

Docs-only commits need only a link check. Basemap regeneration (`prepare_basemap.mjs`, `render_tiles.mjs --check`) is described in [tools/basemap/README.md](tools/basemap/README.md).

### Windows PowerShell gate setup

Run in each shell before the gates:

```powershell
$env:Path = 'C:\msys64\ucrt64\bin;' + $env:Path
Remove-Item Env:VIRTUAL_ENV,Env:PYTHONHOME,Env:PYTHONPATH -ErrorAction SilentlyContinue
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PLAYWRIGHT_MODULE_PATH = 'D:\Downloads\measurement-scripts\node_modules\playwright'
```

- MSYS2 UCRT64 first on `PATH`: the WindowsApps `python3` alias shadows the real interpreter, and the parity script launches `python3` by name.
- Clear `VIRTUAL_ENV`, `PYTHONHOME`, `PYTHONPATH`: a stray inherited `PYTHONPATH` broke the interpreter.
- `PYTHONDONTWRITEBYTECODE=1`: keeps `__pycache__` out of the tree.
- `PLAYWRIGHT_MODULE_PATH`: machine-specific, outside the repo; the network-budget test needs it. It uses local Chrome unless `PLAYWRIGHT_CHROMIUM_CHANNEL=chromium` is set.

## Rules

- This is production. Prefer the smallest change that solves the problem. One branch per feature, small commits, descriptive subjects (`docs:`, `feat:`, `fix:`, `chore:`).
- Free tier only. Do not add paid services, accounts, or hosts.
- Static-first. Do not add a Worker call to any visitor path (cold load, warm load, route, GPS, reroute, schedule, closures, sessions, multi-tab). Visitor Worker calls must stay at 0: event pages show no QR, and posters and menus are static files.
- Never weaken, skip, or loosen a test. If a gate fails, diagnose with a request trace first.
- `frontend/scripts/network-budget.json` is a ratchet. Never raise a ceiling. Targets not yet met are strict expected failures: the suite must fail when one is unexpectedly met, and then someone flips it. Timed scenarios advance the shared Playwright clock once per step and assert elapsed time.
- No third-party runtime hosts: 0 third-party requests. Keep the visible "© OpenStreetMap contributors" attribution.
- Never request, scrape, or bulk-download tiles from OpenStreetMap or any tile server. Regenerate tiles only from the saved extract.
- Never read, print, or commit `.env`, `.dev.vars`, `backend/.env`, access keys, or tokens. `.env.example` files are tracked on purpose.
- Keep graph node IDs, route response shapes, IndexedDB keys, and the baked graph hash contract compatible. Do not renumber nodes.
- Keep the admin shell out of visitor precaching. Test destructive paths on isolated SQLite or local D1 fixtures, never production records.
- Do not describe retired infrastructure (history: [docs/DECISIONS.md](docs/DECISIONS.md)) as current or planned.
- Report what you verified versus what you assumed. Mark anything you could not run as UNVERIFIED.
- Never kill processes by name or pattern; stop only PIDs you started.
- Git: the owner commits, merges and pushes; agents propose the commands and never add Co-Authored-By trailers.

## Security decisions

- Public QR and media use the same approval predicate as the public snapshot. Missing, unapproved, and not-public return an identical 404.
- Menu media is public only while a menu dated yesterday-UTC or later references it (shared cutoff helper).
- Admin previews use an authenticated private/no-store endpoint.
- Event contact details and unapproved events never appear in public data.
- In-app feedback was removed. The D1 feedback table is kept for now; ROADMAP says to drop it once the owner confirms.
- Analytics is off by default. Keep it off until you have decided to disclose it; the client batch size (30) now matches the server limit (30).
- Visitor pages show only static posters and menus added to the release ([docs/PUBLISHING.md](docs/PUBLISHING.md)); stored image addresses are ignored. The admin console has no map; its tools were removed.
- A missing static file returns `index.html` with status 200 (SPA fallback), including `/tiles/*` and `/data/snapshot.*`. Never trust status alone for static assets; check the content type. The service worker's tile and snapshot-payload caches store only `image/png` and `application/json`.
- Keep admin auth, role checks, private fields, and upload validation in the Worker. Never put keys in public files or `VITE_` variables.

## Publishing flow

With the `PUBLISH_HOOK_URL` secret set, step 1 is enough: the Cloudflare build runs `refresh_snapshot.mjs` and ships the approved data ([docs/PUBLISHING.md](docs/PUBLISHING.md)). Steps 2 and 3 are the manual fallback. After changing any of this, run `node scripts/verify_publish_build.mjs`.

1. Admin: approve events, then click **Publish public data**.
2. `frontend/`: `npm.cmd run publish:snapshot -- --since <UTC time recorded before the click>`, review `git diff --stat -- public/data`, then `node scripts/verify_release_snapshot.mjs`.
3. Run the gates, commit pointer and payload together, deploy. Details and fest rollout: [docs/PUBLISHING.md](docs/PUBLISHING.md).

## Current status and open items

Verify with `git log` and `git status`; do not trust this list over the repo.

- Done: repo cleanup, capacity audit, approval fix, feedback removal, refresh throttle, static snapshot pipeline, self-hosted tiles and fonts. Pushed to `main`.
- The committed `frontend/public/data/version.json` is sequence 2 with `allowEmpty: true` and 0 events. It passes the release guard but is not a real publication. The real first snapshot is still to publish.
- Open: real-phone test (GPS, compass, offline routing, schedule age, tiles, exit navigation); deploy at least 3 days before the fest (legacy clients poll the Worker at the old rate until they update); confirm `backend/.env` is untracked (it is not in `git ls-files`), rotate any real credentials, delete retired provider projects; fest-day runbook (publishers, closure process, 05:30 IST reset checklist); measure real deploy time (closure latency = deploy time + up to one poll interval).
- Ask Campus runs in the visitor's browser from saved public campus data and keeps up to 20 turns in the current tab. The report form and college FAQ are pending owner-supplied content. Later: drop the feedback table and remove `/snapshots/*`.
- Owner-deferred decisions: closure-latency target, named publishers, code review.

## Pointers

[README.md](README.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/DECISIONS.md](docs/DECISIONS.md) · [docs/ROADMAP.md](docs/ROADMAP.md) · [docs/CAPACITY.md](docs/CAPACITY.md) · [docs/PUBLISHING.md](docs/PUBLISHING.md) · [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md) · [docs/FEST_READINESS.md](docs/FEST_READINESS.md) · [docs/LOCAL_NAVIGATION.md](docs/LOCAL_NAVIGATION.md) · [tools/basemap/README.md](tools/basemap/README.md)
