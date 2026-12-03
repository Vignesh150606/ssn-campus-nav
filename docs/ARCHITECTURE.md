# Architecture

One Cloudflare deployment serves the React/Vite visitor PWA, a separate `/admin` entry, and the API. Cloudflare Static Assets serve the app shell, basemap, webfonts, bundled campus data, and the public schedule snapshot. The Worker handles admin (including printable event QR downloads), QR and media requests from older clients, and the legacy public export endpoint. Current event posters and food court menus are static files. D1 stores admins, sessions, events, road closures, venue menus, images, audit entries and optional analytics.

## Visitor startup and routing

1. The app loads campus locations, a validated graph, and road status from cached or baked data. A failed graph validation keeps the last valid copy. If both saved and baked data are unavailable, the startup screen offers a retry.
2. Search, route preview, live-GPS directions, and rerouting run locally. The browser and the Worker's route endpoint share the JavaScript router. The Python router is a reference for parity tests. Offline directions use the last available road status.
3. Vite embeds a graph hash in the build. The client checks that version against IndexedDB and loads a new baked graph when the deployed hash changes. Normal visits do not poll the graph endpoint. Road closures have their own refresh path, so a closure can affect routes without a graph rebuild.

The source graph, locations, and bootstrap road data are under `backend/data/`. The [bake script](../backend/scripts/bake_static_data.py) writes the corresponding frontend assets. Keep graph node IDs stable and verify any physical path change before updating the source.

## Live data and publishing

`dataClient.js` reads `/data/version.json` once on a cold open and polls it while visible and online, nominally every 120 seconds with ±20% jitter. Tabs share the deadline and backoff. A new hash triggers a read of the named immutable JSON asset. The client validates the schema, sequence and hash and saves the last good snapshot in IndexedDB. The published closure view applies D1 overrides to the baked road status. Legacy clients still use the Worker bundle during migration.

An authorized admin writes to D1 from the separate admin console. Public schedule assembly selects approved events and omits event contact details. **Publish public data** advances the revision and clears the local edge copy. An operator exports that revision, validates it, and deploys the versioned assets. The build guard rejects bootstrap data. See [Publishing](PUBLISHING.md).

## Map and offline behavior

Leaflet draws routes and markers over campus tiles (256 CSS px, 512 px images) at zooms 15–18. Both map entries use the same campus bounds and versioned same-origin tile URLs. Cloudflare sends immutable cache headers for the tiles. [Basemap sources](../tools/basemap/README.md) documents the saved OpenStreetMap extract, separate survey layer, and offline renderer. Native heading-up mode is the default. Smart heading-up mode uses the app's smoothed heading. [Decisions](DECISIONS.md) explains which part controls rotation in each mode.

The service worker precaches the visitor shell, bundled route data, and four local Latin font files. It revalidates the pointer outside precache and keeps at most two immutable snapshot files in its runtime cache. Admin-only assets are excluded. A separate cache keeps up to 260 successfully viewed tile responses for up to 30 days. The tile collection is outside precache. If a tile is missing, the map continues to display routes, markers, and guidance over its plain background. Waiting service worker updates are announced and applied on an idle open or foreground. Lazy-chunk recovery also waits for navigation to end.
