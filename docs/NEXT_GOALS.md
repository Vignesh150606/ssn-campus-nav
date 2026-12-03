# Next goals

Owner-set priorities after the basemap work. Status is unverified until checked against `git log`. Keep AGENTS.md short; put detail here.

## 1. Smooth, professional route paths (Claude)
The walkway graph was drawn by hand from KML, so route lines look jagged in places. Make them look clean for outsiders.
- Decide first: smooth only the drawn line (display geometry, no change to node IDs, distances or routing) or edit the graph itself. Editing `graph.json` / `walkway_graph.json` touches the routing surface, so full parity (see AGENTS.md Parity policy) and the baked-hash contract apply. Do not renumber nodes.
- Prefer a display-time or build-time geometry pass (simplify, then curve) that keeps every point on the real walkway and never cuts across buildings, gates or closed areas.
- Check on the map at zoom 15-18 with the new tiles. Route quality 400/400 must still pass.

## 2. Full UI redesign (Codex)
Professional, official-college look. Codex does this; Claude reviews. Constraints: free tier, 0 third-party hosts, self-hosted fonts only, static-first, no Worker calls on visitor paths, PWA offline behaviour unchanged. Basemap restyle toward an OSM-like look is a separate Codex job: `.gate-logs/codex-tiles-handoff.md`.

## 3. Last year's events in the Schedule (Claude)
Owner will send screenshots. Create the events one by one with time and place, wired to the existing buttons (e.g. Start navigation). Add sponsor logos in the schedule where possible.
- Sponsor logos: same-origin static assets only, small WebP/PNG/SVG, with alt text; confirm the sponsors have approved use. No hotlinked images.
- Decide whether events ship baked (static) or through the admin publish flow (docs/PUBLISHING.md); never put unapproved or contact data in public files.

## 4. Ask Campus
Ask Campus handles campus questions in common English and Tanglish phrasing. It reads saved places, facilities, events, menus and closures in the browser. Navigate opens the existing route preview. The network gate covers offline use and the trip back to the chat.
- Pending: owner-verified FAQs and accessibility details, the Google Form URL for "Report a problem", and real-phone testing.
- Run the fixed question suite with `npm.cmd run test:campus-help` from `frontend/`. Reassess a classifier only if real questions expose gaps the current matching cannot handle reliably.

## 5. Live navigation behaviour in Leaflet (Claude)
Two problems seen while navigating:
- **Zoom lag:** after starting navigation, changing the zoom while walking leaves the route line at its old scale for about a second, then it jumps to the new scale. The line must scale with the map at once.
- **Turn disturbances:** the map or route line glitches while the phone turns (heading-up rotation, leaflet-rotate, the camera follow).
Likely area: `frontend/src/components/MapView.jsx`, the camera and rotation code, and the new follow-the-walker line (`src/utils/routeDisplay.js`). Find the cause with a trace first, fix it without changing routing, then test on a real phone. UNVERIFIED until reproduced.

## 6. Full bug review (owner, when usage allows)
Complete review with Opus and Astra. Before it: all gates green, real-phone test done.

## Also open (not yet on the list)
- Real-phone test: GPS, compass, offline routing, tiles speed (512 px tiles load slowly on first view; see tile-size options in the Codex handoff).
- Publish a real first snapshot (current `version.json` is an empty bootstrap).
- Deploy at least 3 days before the fest; fest-day runbook (publishers, closures, 05:30 IST quota reset).
- Run full parity once before the release and record the commit in AGENTS.md.
- Accessibility pass (contrast, tap targets, screen readers), Tamil/English text, low-end Android performance.
