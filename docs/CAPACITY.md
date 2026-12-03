# Capacity and free-tier survival

The static-first app serves the visitor shell, basemap, webfonts, graph, locations, schedules, road closures, menus, and poster metadata as Cloudflare Static Assets. Route generation and GPS rerouting run on the visitor's device. Admin QR downloads, and QR or media requests from older clients, use the Worker. The current visitor client requests neither: event posters are static files. Admin writes and publication use the Worker and D1. Visitor analytics is off by default.

| Service | Relevant Free allowance |
| --- | --- |
| Workers | 100,000 requests per account per UTC day and 10 ms CPU per HTTP request. The quota resets at 05:30 IST. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Workers Static Assets | Matching static requests that bypass the Worker are free and unlimited. Limits include 20,000 files per Worker version and 25 MiB per file. [Static Assets billing and limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| D1 | 5 million rows read and 100,000 written per UTC day. Storage limits are 5 GB per account and 500 MB per Free database. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |

## Daily Worker model

The QR and media figures below describe the client before static posters. Treat them as an allowance for older installs, not as current visitor traffic.

Assumptions are 3 foreground sessions per visitor and 80% of sessions starting in a 4.5-hour peak. Session duration, sessions per visitor, and peak share are **unmeasured**. The model assumes one uncached event QR for 20% of visitors, no public media views in the base case, 20/40 seven-call admin cycles, and a hypothetical monitor every five minutes. QR and media view rates are **unmeasured**.

| Visitors/day | Sessions/day | Static model's Worker calls/day | If 10% view one uncached media item |
| ---: | ---: | --- | ---: |
| 10,000 | 10,000 × 3 = 30,000 | 2,000 QR + 0 media + 140 admin + 288 monitor = **2,428** | 3,428 |
| 20,000 | 20,000 × 3 = 60,000 | 4,000 QR + 0 media + 280 admin + 288 monitor = **4,568** | 4,568 + 2,000 media = **6,568** |

The previous five-minute Worker throttle measured 1, 2, and 6 snapshot reads per fresh 2-, 10-, and 30-minute profile. Applying those counts to every session gives the previous model below. Each cell uses the same non-snapshot assumptions as the corresponding column above. The headroom line is 70,000 requests/day. The daily quota is 100,000.

| Visible session | Previous Worker model, 10k | Previous Worker model, 20k | Static Worker model, 10k / 20k |
| --- | ---: | ---: | ---: |
| 2 min | 30,000 × 1 + 2,428 = 32,428 | 60,000 × 1 + 4,568 = 64,568 | 2,428 / 4,568 |
| 10 min | 30,000 × 2 + 2,428 = 62,428 | 60,000 × 2 + 4,568 = **124,568, over quota** | 2,428 / 4,568 |
| 30 min | 30,000 × 6 + 2,428 = **182,428, over quota** | 60,000 × 6 + 4,568 = **364,568, over quota** | 2,428 / 4,568 |

At 20,000 visitors, the assumed peak has 48,000 starts over 16,200 seconds, or 2.96 starts/second. At constant rates, 2-, 10-, and 30-minute sessions correspond to about 356, 1,778, and 5,333 simultaneous foreground sessions. The core visitor workload adds zero Worker invocations. QR, media, admin, and monitor concurrency are unmeasured. Each operator export adds one Worker request, with additional reads for dry runs and retries. Legacy clients can still invoke the old snapshot endpoint during the transition.

Use one UTC quota day when planning the whole peak. Midnight UTC is 05:30 IST. Each day of a multi-day fest has its own quota. Shared-account traffic, unusual QR/media use, older clients, or D1 limits can consume headroom independently.

## Legacy clients at 20,000 visitors

Assume the listed share stays on the old app for all three sessions. Each cell adds the old snapshot reads to 4,568 base Worker calls and shows totals without media / with the modeled 2,000 media reads. Each old session contributes 1, 2, or 6 reads for 2, 10, or 30 visible minutes, respectively. These are the previous local measurements and an estimate of migration traffic.

| Visitors on old app | Old sessions | 2 min | 10 min | 30 min |
| ---: | ---: | ---: | ---: | ---: |
| 0% | 0 | 4,568 / 6,568 | 4,568 / 6,568 | 4,568 / 6,568 |
| 25% | 60,000 × 25% = 15,000 | +15,000 = 19,568 / 21,568 | +30,000 = 34,568 / 36,568 | +90,000 = **94,568 / 96,568** |
| 50% | 60,000 × 50% = 30,000 | +30,000 = 34,568 / 36,568 | +60,000 = 64,568 / 66,568 | +180,000 = **184,568 / 186,568** |

At 25% legacy adoption with 30-minute sessions, both totals exceed the 70,000 headroom line. At 50%, both exceed the 100,000 daily quota. The actual legacy share and upgrade rate are unverified.

## Daily static model

A visible tab group polls the pointer nominally every 120 seconds with ±20% jitter. Only a new hash triggers a download, and the last good public data stays in IndexedDB. A warm profile may skip the opening request, tabs share one schedule, and hidden tabs do not poll. The figures below budget an initial poll and include a poll at an exact session-end boundary. The payload column assumes one download per visitor with one static version and a reusable profile. Cache clears, different devices and new versions can add payload downloads.

| Visible session | Nominal pointer polls/session | Static data requests/day, 10k | Static data requests/day, 20k |
| --- | ---: | ---: | ---: |
| 2 min | 2 | 30,000 × 2 + 10,000 = 70,000 | 60,000 × 2 + 20,000 = 140,000 |
| 10 min | 6 | 30,000 × 6 + 10,000 = 190,000 | 60,000 × 6 + 20,000 = 380,000 |
| 30 min | 16 | 30,000 × 16 + 10,000 = 490,000 | 60,000 × 16 + 20,000 = 980,000 |

Static snapshot traffic is roughly **pointer polls × 235 bytes + payload downloads × published payload size**, before HTTP headers or compression. At 20,000 visitors this models 28.2 MB, 84.6 MB, and 225.6 MB of pointer bodies for the three session lengths, plus 20,000 payloads and separately cached app-shell traffic. Fest-day payload size, compressed bytes, cache hit rate, and app-shell request volume are unmeasured. The intentionally empty release cannot estimate fest-day payload bytes.

### Basemap and webfont traffic

The core app has no third-party runtime dependency. Event pages show only same-origin static posters; poster and photo addresses stored with an event are not loaded. Registration and attribution links only leave the app when selected.

The local 390 × 844 browser fixture measured 16 tile responses (222,712 bytes) on a fresh home load and zero on an unchanged warm reload. The previous 512 px tiles used 386,630 bytes for the same cold viewport. The phone-sized tile coverage scenario, which includes a pinch followed by panning and zooming through the supported range, requested 37 more tiles (637,012 bytes). The tiles keep their 512 px resolution and use indexed PNG where it preserves fine detail. These measurements cover responses from the local static server. Browser and service-worker cache hits are excluded. Viewed tiles also worked after an offline reload.

| Assumed map usage | Tile requests | Tile response bodies |
| --- | ---: | ---: |
| Fresh home session | 16 | 222,712 bytes |
| Unchanged warm session | 0 measured | 0 measured |
| 20k visitors, 3 sessions each, one fresh map per visitor | 20,000 × 16 + 40,000 × 0 = **320,000/day** | 20,000 × 222,712 = **4.45 GB/day** |
| 20k visitors, all 60k sessions cold | 60,000 × 16 = **960,000/day** | 60,000 × 222,712 = **13.36 GB/day** |

Both daily rows are basic-viewport models and assume no additional tiles from panning or navigation. Viewport sizes, cache reuse, zoom behavior, production bandwidth, request overhead, and the mix of map and schedule opens are **unmeasured**. Four precached Latin font files total 127,016 bytes, or 2.54 GB of response bodies if each of 20,000 fresh profiles downloads each once. The tiles and fonts bypass the Worker.

The local Cloudflare output has **269 static files** and **2,840,716 bytes** total. This leaves 19,731 slots under the 20,000-file limit. The largest asset is 254,488 bytes, leaving 25,959,912 bytes under the **per-file** 25 MiB limit. The 226 tiles total 1,758,695 bytes (largest tile 83,390 bytes) against renderer budgets of 15 MB and 2,000 files.

## Local evidence

A production build tested against local fixtures and Chrome recorded one, five, and fourteen version polls for fresh 2-, 10-, and 30-minute sessions with a fixed +10% jitter sample. Each downloaded one payload. Cold navigation and schedule worked with zero Worker calls while the fixture rejected Worker requests with 429 or 500. A ten-minute tab group shared six pointer polls. Hidden tabs issued none. The three-tab static outage made three attempts before suspending refresh. The legacy upgrade fixture made one Worker read before the new build took over. See the [network-budget test](../frontend/scripts/verify_network_budget.mjs) and [ceilings](../frontend/scripts/network-budget.json).

## Unverified in production

Fest-day session length, return frequency, legacy client share, QR and media rates, Worker and D1 usage, deploy and closure propagation times, compressed bandwidth, and quota-outage behavior on phones are unmeasured. The Worker still reads D1 on legacy snapshot cache misses and for its dynamic endpoints. Verify the published schedule, closure freshness, and rollback on the deployed release. See [Publishing](PUBLISHING.md).
