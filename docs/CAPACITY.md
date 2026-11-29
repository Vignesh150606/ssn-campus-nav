# Capacity and free-tier survival

Phase 2b was verified locally on 29 November 2026 (IST) against the Cloudflare production build, an isolated SQLite fixture, and a real Chrome service worker. No production requests or load tests were made for this phase.

## What fits the free tier

Under the short-session assumptions below, the model gives **32,428 Worker calls/day** for 10,000 visitors and **64,568/day** for 20,000. These estimates fit the 100,000-call daily account allowance. Long sessions, uncached QR and media traffic, and other Workers on the account draw from the same budget. A new visitor still needs the Worker for a fresh schedule or menu. The static shell, bundled campus data, search, and local routing can operate without it.

| Service | Free allowance relevant to the app |
| --- | --- |
| Workers | 100,000 requests per account per UTC day. The limit resets at 05:30 IST. HTTP invocations have a 10 ms CPU limit. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Workers Static Assets | Matching static-only asset requests do not count toward the Worker quota. 20,000 files per Worker version and 25 MiB per file. [Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| D1 | 5 million rows read and 100,000 written per UTC day. 5 GB account storage and 500 MB per Free database. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |

The [Worker config](../frontend/cloudflare.config.ts) sends `/api`, `/api/*`, `/snapshots/*`, and `/media/*` to the Worker first. The app shell, graph, location data, and bootstrap closures are static assets. Published schedules, closures, menus, and posters share one Worker snapshot. Public event QR and images require event approval. Menu images must be referenced by a menu dated yesterday UTC or later. Admin previews use authenticated routes.

## Snapshot refresh and outage behavior

- An open tab can make one initial request if the shared deadline permits and the saved snapshot is at least two minutes old. Further automatic fetches share a nominal five-minute interval with ±20% jitter. Hidden and offline tabs do not fetch. Tabs in the same browser profile share the deadline and backoff when local storage is available.
- Network, quota, or service failures use nominal backoff of 5, 10, and 20 minutes with jitter, capped at 30 minutes. After three consecutive failures automatic attempts stop until reopening the app or explicitly retrying. Reopening still honors the persisted deadline. Saved data and the last road-status timestamp remain available.
- The Worker can keep a snapshot in a data-center-local cache for 60 seconds. This can reduce D1 reads. The five-minute client interval means some published updates can take several minutes to reach a visible tab. It supersedes the earlier 90-second freshness assumption. Offline devices, failures, and snapshot-version collisions can extend the delay. [Client policy](../frontend/src/data/dataClient.js) · [Worker snapshot](../frontend/worker/snapshots.js) · [Open snapshot-version issue](ROADMAP.md#cloudflare-acceptance)

## Measured request budgets

These are local browser measurements, including requests from the service worker. Third-party tiles and fonts were stubbed. The fixture counts scheduled snapshot reads without browser HTTP caching, so these figures describe the budget, not live edge traffic.

| Scenario | Snapshot calls | Worker calls |
| --- | ---: | ---: |
| Cold home | 1 | 1 |
| Warm reload | 0 | 0 |
| Ordinary route, two minutes of GPS, and off-route reroute | 0 | 0 |
| Navigation exit | 0 | 0 |
| Warm schedule and closure view | 0 | 0 |
| Event QR | 0 | 1 |
| Admin sign-in, edit, and publish | 0 | 7 |
| Visible tab, ten simulated minutes | 2 | 2 |
| Hidden tab, ten simulated minutes | 0 | 0 |
| Two simultaneous tabs, one-hidden case, and minute-four join | 3 each | 3 each |
| Simulated 429, cold navigation | 1 | 1 |
| Simulated 429, warm schedule | 3 | 3 |
| Simulated 429, three tabs | 3 combined | 3 combined |

The hidden peer showed the refreshed event from IndexedDB without requesting the snapshot. During a warm quota outage, the saved schedule stayed visible and the road-status timestamp and local route preview remained available. Both the warm and three-tab outage scenarios stayed silent for a further 30 simulated minutes after the third failure. Live app startup counts can differ with cache state, network timing, and device behavior. [Network-budget test](../frontend/scripts/verify_network_budget.mjs) · [Budget ceilings](../frontend/scripts/network-budget.json)

## Fest traffic model

Assume three two-minute app sessions per visitor, one snapshot per session, 20% of visitors fetching one uncached event QR, no public media, and default analytics off. Staff complete 20 sign-in/edit/publish cycles at base traffic and 40 at double traffic, with seven Worker calls per cycle. Include 288 calls/day for a hypothetical five-minute health probe. That probe is a modelling assumption.

| Worker traffic | Base, 10,000 visitors/day | Double, 20,000 visitors/day |
| --- | ---: | ---: |
| Snapshots | 10,000 × 3 × 1 = 30,000 | 20,000 × 3 × 1 = 60,000 |
| Uncached event QR | 10,000 × 20% = 2,000 | 20,000 × 20% = 4,000 |
| Admin | 20 × 7 = 140 | 40 × 7 = 280 |
| Modelled monitoring | 288 | 288 |
| **Total** | **30,000 + 2,000 + 140 + 288 = 32,428** | **60,000 + 4,000 + 280 + 288 = 64,568** |
| **Headroom against 100,000** | **67,572** | **35,432** |

If 2,000 or 4,000 foreground profiles each reach the three-snapshot ten-minute ceiling, snapshots alone would account for 6,000 or 12,000 calls. With 400/800 QR reads, 35/70 admin calls, and two probes, that makes **6,437 / 12,872** estimated calls in the window. This burst is part of daily traffic. If every session instead used all three attempts, the daily model would reach **92,428 / 184,568**. Browser and service-worker caches may reduce calls. A Worker-side 304 still requires an invocation.

Each snapshot cache miss runs four D1 reads for the version, verified events, closure overrides, and relevant menus. Actual rows scanned depend on data volume, query plans, cache locality, and concurrent misses. Use Cloudflare dashboard counters for real D1 headroom. Uploaded menu or event media also consume D1 storage and can add public Worker reads outside these estimates.

### Scheduler hardening capacity model

This model takes **20,000 visitors on fest day** as the base case and compares it with 10,000. It assumes **three sessions per visitor** and **80% of sessions starting in a 4.5-hour peak**. Real session length, sessions per visitor, and peak share are unmeasured. The local fresh-profile browser scenarios measured 1, 2, and 6 snapshot calls for 2, 10, and 30 visible minutes, respectively, including the opening fetch and using a deterministic +10% jitter sample. These are scenario measurements, not production averages.

| Average visible session | Measured calls per session | 10,000 visitors, 30,000 sessions | 20,000 visitors, 60,000 sessions |
| --- | ---: | ---: | ---: |
| 2 min | 1 | 30,000 × 1 + 2,000 + 140 + 288 = **32,428** | 60,000 × 1 + 4,000 + 280 + 288 = **64,568** |
| 10 min | 2 | 30,000 × 2 + 2,000 + 140 + 288 = **62,428** | 60,000 × 2 + 4,000 + 280 + 288 = **124,568** — over quota and headroom |
| 30 min | 6 | 30,000 × 6 + 2,000 + 140 + 288 = **182,428** — over quota and headroom | 60,000 × 6 + 4,000 + 280 + 288 = **364,568** — over quota and headroom |

The headroom line is 70,000 Worker requests. The daily account quota is 100,000. The fixed terms are uncached event QR, admin calls, and modelled monitoring.

At 20,000 visitors, fixed traffic is 4,568 requests/day. To stay strictly below each line, the maximum integer snapshot budgets are 65,431 and 95,431 requests/day. Divide those by 60,000 sessions for average limits of **1.090516…** and **1.590516…** snapshot calls/session, respectively.

With an opening fetch in every session, both lines can be met reliably by allowing at most one call at the specified session length. To guarantee this even at −20% jitter, the shortest possible refresh delay must exceed the session length. The interval estimates below apply to both lines and leave the current nominal five-minute interval unchanged.

| Visible session | Nominal interval needed for a one-call guarantee |
| --- | --- |
| 2 min | More than 2.5 min. The current five minutes fits. |
| 10 min | More than 12.5 min. |
| 30 min | More than 37.5 min. The scheduler's current 30-minute delay cap would also need review if this were pursued. |

For the 20,000-visitor base, the peak has 60,000 × 80% = 48,000 session starts over 16,200 seconds, or 2.96 starts/s. Simultaneous sessions are estimated as start rate × session duration. The peak Worker rate assumes 80% of daily QR and admin traffic falls inside the same window, plus roughly 54 evenly spaced monitoring calls. It attributes each session's measured calls to its start rate.

| Window | Starts/s | Simultaneous foreground sessions | Modelled Worker calls/s |
| --- | ---: | ---: | ---: |
| 4.5 h peak, 2 min sessions | 2.96 | 356 | 3.18 |
| 4.5 h peak, 10 min sessions | 2.96 | 1,778 | 6.14 |
| 4.5 h peak, 30 min sessions | 2.96 | 5,333 | 17.99 |
| 10 min flash crowd at 3× starts | 8.89 | 1,067 / 5,333 / 8,889 for 2 / 10 / 30 min sessions at minute ten | 9.53 / 15.16 / 27.01 average for 2 / 10 / 30 min sessions |

The flash row assumes the crowd starts from the ordinary peak rate, with roughly 5,333 new sessions in ten minutes, and QR/admin traffic also at 3× their peak averages. Only ten minutes of extra starts can overlap, even for 30-minute sessions. For the average Worker rate, the added starts contribute one opening fetch each, plus the 5.5-minute refresh for the first 45% of added starts in the 10- and 30-minute scenarios. Later refreshes from the flash crowd fall outside the window. Live burst capacity remains unverified.

For this budget, assume the **whole peak falls inside one UTC day**. The quota resets at **00:00 UTC (05:30 IST)**. A multi-day fest gets a fresh quota each UTC day, shared across the account.

## Remaining verification

- Actual fest attendance, short and long session mix, account-wide traffic, site-level CPU, D1 rows and storage, edge cache hit rate, and concurrent publish timing were not measured. Staying below the daily request allowance does not establish burst capacity.
- Validate closure freshness with staff on real phones. The route engine can use saved or baked road status when live data is unavailable. Campus closure signage remains important while a snapshot is stale.
- OpenStreetMap tiles and Google Fonts remain separate network dependencies. Review the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) before any basemap changes. Viewed tiles can be cached and the campus graph remains usable on a partial basemap.
- A baked public snapshot and static publication would remove the cold visitor's dynamic data dependency. Continue to enforce the zero-Worker cold-load target as an expected failure until that change lands. Verify published event and menu content, cache rollover, and rollback independently before relying on that release.

For local setup and publication, see [Cloudflare operations](CLOUDFLARE.md). For operator phone and outage checks, see [Fest readiness](FEST_READINESS.md).
