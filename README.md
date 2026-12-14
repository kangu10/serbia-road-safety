# Serbia Crash Atlas

A local MapLibre prototype built from the cleaned 2015–2025 crash GeoPackage. As you zoom in, the grid cross-fades from H3 resolution 4 through 8, then fades into individual crash points between map zoom 10.9 and 11.7. **All points** displays the points at any zoom while retaining the date and type filters.

## Open the prototype

Install the dependencies and start Vite from the project folder.

```powershell
npm.cmd install --cache .npm-cache
npm.cmd run dev
```

Open [the local atlas](http://127.0.0.1:5178/) while Vite is running. Both `npm.cmd run dev` and `npm.cmd run preview` listen on that address. If the browser reports that the connection was refused, start one of those commands again from this folder.

The crash data assets are included. The three OpenMapTiles basemaps use the OpenFreeMap tile service and require internet access. The project uses IBM Plex Sans for the interface and map labels.

The language menu defaults to Serbian Latin and also offers Serbian Cyrillic and English. Crash popups use the original Serbian participant and crash descriptions and the GeoPackage's English translations.

**Analytics** loads daily municipality and severity counts on demand. The dashboard includes municipality rankings, a time series with daily through annual grouping, and totals by day of week. **About** offers the cleaned GeoPackage as a ZIP download.

Hold the right mouse button and drag sideways to rotate or up and down to tilt. On a touchscreen, drag two fingers up or down together to tilt. As you tilt, H3 cells rise into columns whose heights are proportional to the filtered crash counts within each resolution. During a zoom transition between H3 resolutions, the flat grids cross-fade between the outgoing and incoming columns. **Fit Serbia** returns to the flat, north-up overview.

Use `npm.cmd run build` to create `dist/`. Serve that folder over HTTP with byte-range requests enabled for the PMTiles archive. To inspect the built version locally, run `npm.cmd run preview`.

## Rebuild the map data

The script needs Python packages `geopandas`, `h3` and `pyogrio` with GDAL 3.8+ and its PMTiles writer. Pass the cleaned GeoPackage containing the `crashes` and `crash_details` layers.

```powershell
python scripts/build-data.py 'C:\work\Serbia car accidents map\serbia_accidents_2015_2025_serbia_kosovo.gpkg'
```

The working GeoPackage keeps crashes covered by the combined Serbia and Kosovo administrative boundaries, including points on the boundary. The cutline uses OpenStreetMap data © OpenStreetMap contributors under the Open Database License. [Serbia boundary](https://www.openstreetmap.org/relation/1741311) · [Kosovo boundary](https://www.openstreetmap.org/relation/2088990)

Map and Analytics share date, severity, and municipality filters. The filter worker loads the municipality index on demand and loads H3 memberships as each resolution approaches. Every hex count uses the actual point locations at that resolution. The hexagon colors and legend use the highest matching cell count at the current resolution. The point layer reads visible ranges from `public/data/crashes.pmtiles`. Point details are fetched on demand. Selecting a municipality frames its main concentration of crash locations.

When regenerating grids from the same GeoPackage, add `--overview-only` to reuse the existing point archive and popup files.

A full rebuild also generates the analytics data and ZIP download. To refresh just those two assets from the same GeoPackage, run `python scripts/build_site_data.py <path-to-geopackage>`. Serve the download from object storage if your site host's per-file limit is below the ZIP size.

## Backlog

- **Low priority. Related coverage in crash popups.** Pilot matching Serbian news articles, video reports, and official statements to a sample of fatal crashes from 2025. Measure coverage and review effort. Show confirmed links in the popup for the corresponding `crash_id`.
