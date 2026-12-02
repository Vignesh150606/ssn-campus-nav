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

Regeneration reads the saved geometry and uses an offline Chromium context. The prep script retains the original road class, access, land-use and label tags needed by the renderer. The renderer reports coverage and PNG bytes per zoom. It verifies the exact set of XYZ files, image dimensions, nonuniform pixels, content revision, and size budgets (15 MB, 2,000 files). Faint geographic reference lines provide context in sparsely mapped areas. Keep the manifest and tile files together when publishing a new basemap.

`style.json` holds the palette, road widths and casings in CSS pixels, and the pixel ratio. The land, water, residential, pitch and major-road colours follow the [OpenStreetMap Carto style](https://github.com/openstreetmap-carto/openstreetmap-carto/tree/master/style). Darker building fills, outlines, grass, minor-road casings and footpaths meet the app's existing contrast thresholds. The test also checks tracks and the added surface colours. The white route casing and marker outlines help distinguish overlays on darker fills.

Labels come from the saved names and route references. The renderer uses the existing Inter font and computes label placement for the whole map at each zoom. Adjacent tiles draw the same label in world coordinates, so text crossing a tile boundary aligns. The map omits features absent from the extract, including separate place and point-of-interest layers. Route-reference text, label placement, and the salt-pond fill are simpler than OSM Carto's.

The renderer uses the already locked `sharp` version as a direct development dependency. It encodes indexed PNGs without dithering, with lossless PNG for tiles where the palette would shift any RGB channel by more than 32 levels or shift more than 0.2% of pixels by more than 8 levels. All deployed files keep the same PNG paths and MIME type.

Sharpness: each tile is `tileSize × pixelRatio` pixels (512) at the same `/tiles/{z}/{x}/{y}.png` paths and numbering. Leaflet displays each tile at 256 CSS pixels, giving high-density screens more detail. The renderer scales the SVG with a `viewBox` at a device scale of 1. At `deviceScaleFactor: 2`, Chrome rasterised 2 or 3 of the 226 tiles differently between runs.

Tiles are replaced atomically, and identical outputs keep their existing files. If a generation fails partway, rerun it and check the manifest before publishing.
