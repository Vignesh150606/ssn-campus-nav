# Campus basemap source

The basemap combines © OpenStreetMap contributors, ODbL, with the repository's standalone CSE–IT KML line. Keep those data layers separate. The route-directions KML export is an existing routing input whose redistribution rights for a basemap have not been established. The renderer uses the standalone KML line for the survey overlay. It does not change routing data.

The saved Overpass response covers only the padded campus bounding box in `campus.overpassql`. The raw OSM extract and its normalized GeoJSON are available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See [OpenStreetMap attribution](https://www.openstreetmap.org/copyright).

From `frontend` with the Playwright tools already configured as described in [AGENTS.md](../../AGENTS.md):

```powershell
node scripts/prepare_basemap.mjs
node scripts/render_tiles.mjs --dry-run
node scripts/render_tiles.mjs
node scripts/render_tiles.mjs --check
```

Regeneration reads the saved geometry and uses an offline Chromium context. The renderer reports coverage and PNG bytes per zoom. It verifies the exact set of XYZ files, 256 px dimensions, nonuniform pixels, content revision, and size budgets. The faint geographic reference lines continue through sparse areas without depicting invented roads or buildings. Keep the manifest and tile files together when publishing a new basemap.
