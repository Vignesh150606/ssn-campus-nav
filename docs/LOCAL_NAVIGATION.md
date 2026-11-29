# Local campus navigation

See [Architecture](ARCHITECTURE.md) for startup, graph versioning, and the public data flow.

## Independence from the API

Baked campus locations and a validated graph let a fresh visitor search and get walking directions during a Worker outage. A returning visitor can reuse the last valid graph from IndexedDB. The graph version is embedded in the build, and ordinary visits do not poll the graph API. The next route can use updated closures without waiting for a graph update.

| Action | Data used |
| --- | --- |
| Search, location details, and route preview | Baked or saved locations and graph |
| Turn-by-turn guidance and rerouting | On-device GPS and route calculations, with the last available road status |
| Schedule, closures, menus, and posters | Published campus snapshot, with the last good copy in IndexedDB |
| Open an event from a printed QR | Static app shell and the published or saved schedule |
| Generate or fetch an event QR image | Worker QR endpoint, or a previously cached public image |
| Admin actions and deliberate feedback submission | Worker API |

Keep the graph record, snapshot cache keys, and route response contract compatible. The PWA protects active navigation from automatic app-reload paths.

## Verification

The full [pre-commit checks](../AGENTS.md#checks) cover router parity, route quality, network budgets, and PWA behavior. The parity check compares the browser and Worker routing engine with the Python reference on the same inputs. The network-budget check uses isolated fixtures with the real app build and service worker.

Phone checks still matter for locating and reopening a route offline, closure freshness on reconnect, accuracy around real junctions, and compass behavior while walking. Use the [fest checklist](FEST_READINESS.md) for these field checks.
