# Campus basemap source

The basemap combines © OpenStreetMap contributors, ODbL, with the repository's standalone CSE–IT KML line. Keep those data layers separate. The route-directions KML export is an existing routing input whose redistribution rights for a basemap have not been established. The renderer uses the standalone KML line for the survey overlay. It does not change routing data.

The saved Overpass response covers only the padded campus bounding box in `campus.overpassql`. The raw OSM extract and its normalized GeoJSON are available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See [OpenStreetMap attribution](https://www.openstreetmap.org/copyright).

From `frontend` with the Playwright tools already configured as described in [AGENTS.md](../../AGENTS.md):

```powershell
node scripts/prepare_basemap.mjs
node scripts/render_tiles.mjs --dry-run
node scripts/render_tiles.mjs
node scripts/render_tiles.mjs --check
node scripts/verify_basemap_contrast.mjs
```

Regeneration reads the saved geometry and uses an offline Chromium context. The renderer reports coverage and PNG bytes per zoom. It verifies the exact set of XYZ files, image dimensions, nonuniform pixels, content revision, and size budgets (15 MB, 2,000 files). The faint geographic reference lines continue through sparse areas without depicting invented roads or buildings. Keep the manifest and tile files together when publishing a new basemap.

`style.json` holds the palette, `outlineWidth` and `casingExtra` (stroke widths in CSS pixels) and `pixelRatio`. `verify_basemap_contrast.mjs` fails if the palette misses its legibility targets: outlines and road casing at least 3:1 against the ground, building fill 1.6:1, green fill 1.5:1, walkway and survey lines at least 3:1 against every fill, the route line at least 3:1 against its white casing and the preview line at least 3:1 against every fill. The blue route line and the marker colours cannot reach 3:1 against fills this much darker than the ground, so the white route casing and marker outline carry them; the script prints those figures without failing on them.

Sharpness: each tile is `tileSize × pixelRatio` pixels (512) at the same `/tiles/{z}/{x}/{y}.png` paths and numbering. The Leaflet layer keeps `tileSize` 256, so the map code, the service worker rules and leaflet-rotate see no change. A 512 px tile at `tileSize: 512` with `zoomOffset: -1` would keep one image pixel per CSS pixel and would not sharpen phone screens. The renderer scales the SVG with a `viewBox` at a device scale of 1: Chrome's `deviceScaleFactor: 2` rasterised 2 or 3 of the 226 tiles differently on every run, which the `viewBox` approach does not (six identical runs).

On Windows a write can fail with `open UNKNOWN` on an existing tile. Run the render again; the output is repeatable, so a completed run has the same revision.
