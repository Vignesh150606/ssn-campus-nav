# Decisions

Moved from Vercel + Render + Supabase to Cloudflare static + Worker + D1 (Nov 2026).

Ending navigation clears the active trip without an in-app feedback prompt or submission.

## Route in the browser by default

Campus navigation should remain usable when the API is unreachable. The deployed graph is small enough to bundle, validate, and retain locally. The browser and Worker share one JavaScript route engine. The Python reference and parity checks help preserve the behavior of GPS snapping, closure penalties, and turn detection when either implementation changes.

## Confirm a deviation across three GPS fixes

The [location provider](../frontend/src/context/LocationProvider.jsx) scales the off-route threshold to 1.3 times the fix's reported accuracy, within 20–60 m. Three consecutive accepted fixes beyond that threshold are required before marking the user off-route. Returning to the route likewise takes three fixes inside a tighter threshold of 65% of the entry distance. This keeps noisy fixes from triggering reroutes or repeatedly flipping the route state.

## Update the graph and closures independently

The graph changes with source-data releases, so the build hash is the graph update signal. Road closures, schedules, menus, and posters change between releases. A combined snapshot reduces requests for those datasets and keeps a consistent revision for the client to cache. Keeping the last valid copy provides a usable view during an outage.

Versioned static snapshots keep anonymous refresh traffic outside the Worker quota while preserving a single approved revision for all public views.

## One map rotation controller at a time

Native is the default heading-up mode. Leaflet Rotate's device-orientation controller owns the map bearing in this mode. The app smooths the bearing at the map boundary to reduce jitter and handle the north crossing.

Smart is an optional mode. The app's camera logic combines compass heading and GPS course, then `MapView` applies that heading through Leaflet. The native controller is disengaged while Smart mode drives the bearing. Exclusive ownership prevents two controllers from writing competing bearings. The position marker's heading is a separate visual indicator.

## Isolate admin assets and access

The admin console shares the Worker's origin and uses a separate HTML entry and bundle. This keeps admin-only code out of visitor offline downloads and lets the Worker enforce sessions and role checks on admin operations. Public data is assembled separately from privileged records.

## Keep map tiles as a revisit cache

The PWA caches eligible tiles requested while viewing the campus. It can navigate with an incomplete basemap because the route graph is independent of those tiles. A whole-campus offline map would require a tile source that permits bulk offline use.
