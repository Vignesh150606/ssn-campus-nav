# Architecture

One Cloudflare Worker serves the React/Vite visitor PWA, a separate `/admin` entry, and the API. Cloudflare Static Assets serve the app shell, bundled location data, and walking graph. The Worker handles `/api`, `/snapshots`, and `/media`. D1 stores admins, sessions, events, road closures, venue menus, images, audit entries, feedback, and optional analytics.

## Visitor startup and routing

1. The app loads campus locations, a validated graph, and road status from cached or baked data. A failed graph validation keeps the last valid copy. If both saved and baked data are unavailable, the startup screen offers a retry.
2. Search, route preview, live-GPS directions, and rerouting run locally. The browser and the Worker's route endpoint share the JavaScript router. The Python router is a reference for parity tests. Offline directions use the last available road status.
3. Vite embeds a graph hash in the build. The client checks that version against IndexedDB and loads a new baked graph when the deployed hash changes. Normal visits do not poll the graph endpoint. Road closures have their own refresh path, so a closure can affect routes without a graph rebuild.

The source graph, locations, and bootstrap road data are under `backend/data/`. The [bake script](../backend/scripts/bake_static_data.py) writes the corresponding frontend assets. Keep graph node IDs stable and verify any physical path change before updating the source.

## Live data and publishing

`dataClient.js` reads the combined `/snapshots/campus.json` response for the schedule, closures, menus, and posters. The client shares the fetch, retains the last good copy in IndexedDB, and refreshes subscribed datasets while the page is visible. The Worker can cache a snapshot for 60 seconds. Visible subscriptions check at roughly 30-second intervals when online.

An authorized admin writes to D1 from the separate admin console. Public schedule assembly selects approved events and omits event contact details. Event, closure, and menu writes advance the database snapshot revision. **Publish public data** advances it explicitly and clears the snapshot cached at the current Cloudflare location. Other locations pick up refreshed data as their cached responses expire. See [Cloudflare operations](CLOUDFLARE.md) for setup and rollout.

## Map and offline behavior

Leaflet draws the route, markers, and map tiles. Native heading-up mode is the default. Smart heading-up mode uses the app's smoothed heading. [Decisions](DECISIONS.md) explains which part controls rotation in each mode.

The service worker precaches the visitor shell, bundled route data, and visitor assets. Admin-only assets are excluded. Map tiles already seen within the campus cache's bounds can be available offline. Routes, markers, and guidance can still display when basemap tiles are missing. The app defers reloads for service worker updates and failed lazy-chunk recovery until active navigation ends.
