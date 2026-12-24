# SSN Campus Navigator

SSN Campus Navigator is an installable walking-navigation app for SSN College of Engineering, Chennai. Visitors can scan an event QR code, read the schedule, search campus buildings, and get turn-by-turn directions. Routing runs on the device with baked or saved campus data. Ask Campus uses that same local data to answer questions about places, facilities, menus, events and closures.

The [campus site](https://campus-nav.ssn-campus-nav.workers.dev/) uses React, Vite, Leaflet, and OpenStreetMap. Cloudflare Workers serve the app and API, and D1 holds live data. Staff use the separate [admin console](https://campus-nav.ssn-campus-nav.workers.dev/admin) to approve events, publish updates, and manage road closures. Food court menu photos ship with [static releases](docs/PUBLISHING.md#add-a-food-court-menu-photo).

## Run locally

The locked Cloudflare CLI supports Node.js 22.23+, 24.22+, or 26.12+ on those major release lines. From the repo root:

```sh
cd frontend
npm ci
npm run dev:cloudflare
```

Initialize the local D1 schema before testing API or admin flows. The [Cloudflare operations guide](docs/CLOUDFLARE.md#initialize-or-verify-the-database) has the schema command. The Cloudflare build uses same-origin API calls and needs no `.env` file by default. See the [environment reference](.env.example) for optional settings. Keep private credentials out of Git and public Vite variables.

## Check and deploy

Run these checks from `frontend/`.

```sh
npm run lint
npm run test:cloudflare
node scripts/verify_pwa.mjs
npm run build:cloudflare
```

The connected Cloudflare Worker builds on pushes to `main` using `frontend/` as the root and `npm run build:cloudflare` as the build command. It publishes that output with `npm run deploy:cloudflare`. A new D1 environment needs schema setup before the API serves traffic. Follow the [Cloudflare operations guide](docs/CLOUDFLARE.md) for access and rollback. Generate event QR codes from the Cloudflare site so they link to the correct host.

## Repository map

| Path | Purpose |
| --- | --- |
| `frontend/src/` | Visitor and admin UI, navigation, and offline storage |
| `frontend/worker/` | Cloudflare API and D1 schema |
| `frontend/public/data/` | Baked graph, locations, and bootstrap road status |
| `backend/data/` and `backend/scripts/` | Campus survey and source data, plus Python graph tools |
| `scripts/routing_parity/` | Comparison of the JavaScript and Python routers |

See [Architecture](docs/ARCHITECTURE.md), [Decisions](docs/DECISIONS.md), [Open issues](docs/ROADMAP.md), and [Contributing](CONTRIBUTING.md). AI coding agents start from [AGENTS.md](AGENTS.md). Earlier phase notes and audits are historical references.

## Report a problem

Found an error? [Open an issue](https://github.com/Vignesh150606/ssn-campus-nav/issues) or send a pull request. [Contributing](CONTRIBUTING.md) has the steps.

## Licence

The code is under the [MIT License](LICENSE), Copyright (c) 2026 [Vignesh150606](https://github.com/Vignesh150606). Keep that notice in any copy.

These parts belong to others and are not covered by it:

- Map data and databases derived from it: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See [the basemap notes](tools/basemap/README.md).
- Fonts in `frontend/public/fonts/`: SIL Open Font License 1.1, with the licence files in that folder.
- The SSN name and logo, and event posters, menus and photos: their owners.
