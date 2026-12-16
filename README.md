# Road safety in Serbia

A MapLibre app built from police-recorded crashes since 2015. The map view selector offers **Hexagons**, **Points** and **Heatmap**. The hexagon grid cross-fades from H3 resolution 4 through 10 as you zoom. The heatmap shows relative crash density and scales its intensity to the number of mapped crashes in the selection. All three views use the shared filters.

## Open the prototype

Install the dependencies and start Vite from the project folder.

```powershell
npm.cmd install --cache .npm-cache
npm.cmd run dev
```

Open [the local app](http://127.0.0.1:5178/) while Vite is running. Both `npm.cmd run dev` and `npm.cmd run preview` listen on that address. If the browser reports that the connection was refused, start one of those commands again from this folder.

The crash data assets are included. Light, Dark and Street use OpenFreeMap tiles. Satellite uses the 2025 EOxCloudless Sentinel-2 mosaic with OpenFreeMap place labels. All basemaps require internet access. The project uses IBM Plex Sans for the interface and map labels. [EOxCloudless imagery and licensing](https://cloudless.eox.at/pricing)

Set `VITE_MAPBOX_ACCESS_TOKEN` in `.env.local` for local development or as a GitHub Actions repository variable for the published site. The token enables the Mapbox Satellite imagery tileset. This is a browser-facing public token. MapLibre requests the tiles directly from Mapbox. [Mapbox Satellite tileset](https://docs.mapbox.com/data/tilesets/reference/mapbox-satellite/)

The language menu defaults to Serbian Latin and also offers Serbian Cyrillic and English. Crash popups use the original Serbian participant and crash descriptions and the GeoPackage's English translations.

**Analytics** loads daily municipality and severity counts on demand. The dashboard includes municipality rankings, a time series with daily through annual grouping and totals by day of week. **About** offers the cleaned GeoPackage as a ZIP download.

The municipality chart can rank the selected crashes by count, per 100,000 residents or per 100 km². The denominators in `public/data/municipality-baselines.json` use Table 1.1 of the Statistical Office's 2025 publication, which includes mid-2024 population estimates. Niš uses the city figures minus Niška Banja, which appears separately in the crash records. Požarevac, Užice and Vranje use city-wide figures. [Municipalities and Regions of the Republic of Serbia, 2025](https://www.stat.gov.rs/en-us/publikacije/publication/?p=17630)

The **Per km of road** metric divides the filtered crash count by the road kilometres inside each municipality. Road lengths use the cleaned December 2026 network and the 9 December 2026 Geofabrik municipality boundaries, measured in UTM zone 34N. The calculation excludes the remaining bridleways and counts separately mapped carriageways as separate lines. The app loads only the resulting totals. [Geofabrik Serbia extract](https://download.geofabrik.de/europe/serbia.html) · [OpenStreetMap attribution](https://www.openstreetmap.org/copyright)

Hold the right mouse button and drag sideways to rotate or up and down to tilt. On a touchscreen, drag two fingers up or down together to tilt. As you tilt, H3 cells rise into columns whose heights are proportional to the filtered crash counts within each resolution. During a zoom transition between H3 resolutions, the flat grids cross-fade between the outgoing and incoming columns. **Fit Serbia** returns to the flat, north-up overview.

Use `npm.cmd run build` to create `dist/`. Serve that folder over HTTP with byte-range requests enabled for the PMTiles archive. To inspect the built version locally, run `npm.cmd run preview`.

## Automatic data updates

The GitHub Pages workflow checks the open data portal each day. A new workbook checksum triggers a rebuild of the map, Analytics and downloadable GeoPackage, followed by deployment. The build starts from the repository's curated 2015–2025 GeoPackage and imports the latest cumulative workbook for each subsequent year. Generated files are published with the site. If the source fails validation, Pages continues to serve the previous release. The About page shows the source's latest coverage date.

The refresh uses the same OpenStreetMap cutline as the baseline. The cutline in `scripts/serbia-kosovo-boundary.geojson.gz` contains relations [1741311](https://www.openstreetmap.org/relation/1741311) and [2088990](https://www.openstreetmap.org/relation/2088990), retrieved 11 December 2026. © OpenStreetMap contributors under the [Open Database License](https://www.openstreetmap.org/copyright).

Automatic imports preserve the weather estimates in the baseline and apply the weather files in `scripts/weather/`. The 2026 file samples [Copernicus ERA5-Land hourly time-series data](https://doi.org/10.24381/ee82e357) at the nearest 0.1° grid point. The join uses the crash ID, timestamp and coordinates so corrections to the source workbook do not inherit a stale estimate. Records with no estimate count under **All conditions**.

Use `scripts/prepare_weather.py` with a GeoPackage, year, output path and the regional ERA5-Land NetCDF archives containing hourly temperature, de-accumulated total precipitation and de-accumulated snowfall. The script uses pandas, xarray, h5netcdf and the Europe/Belgrade time zone. On systems without the IANA time zone database, install `tzdata`.

## Rebuild the map data

The script needs Python packages `geopandas`, `h3` and `pyogrio` with GDAL 3.8+ and its PMTiles writer. Pass the cleaned GeoPackage containing the `crashes` and `crash_details` layers.

```powershell
python scripts/build-data.py 'C:\work\Serbia car accidents map\serbia_accidents_2015_2025_with_era5_land.gpkg'
```

The working GeoPackage keeps crashes covered by the combined Serbia and Kosovo administrative boundaries, including points on the boundary. The cutline uses OpenStreetMap data © OpenStreetMap contributors under the Open Database License. [Serbia boundary](https://www.openstreetmap.org/relation/1741311) · [Kosovo boundary](https://www.openstreetmap.org/relation/2088990)

Map and Analytics share date, severity, municipality, weather and participant filters. The participant filter uses the five categories recorded in the source. A crash with multiple categories can match any of them and counts once in the selected view. Rain and snowfall are rounded separately to 0.01 mm. Mixed conditions match both rain and snow, and missing estimates are included only in the all-weather totals. The filter worker loads the municipality and participant indexes on demand and loads H3 memberships as each resolution approaches. The two finest resolutions load geometry for the visible area. Every hex count uses the actual point locations at that resolution. The hexagon colors and legend use the highest matching cell count at the current resolution. The point and heatmap views share visible tiles from `public/data/crashes.pmtiles`. Point details are fetched on demand. Selecting a municipality frames its main concentration of crash locations.

When regenerating grids from the same GeoPackage, add `--overview-only` to reuse the existing point archive and popup files.

A full rebuild also generates the analytics data and ZIP download. To refresh just those two assets from the same GeoPackage, run `python scripts/build_site_data.py <path-to-geopackage>`. Serve the download from object storage if your site host's per-file limit is below the ZIP size.

To refresh the road kilometres, run `python scripts/build_road_lengths.py <cleaned-road-geopackage> <geofabrik-serbia-geopackage>`.

## Backlog

- **Low priority. Related coverage in crash popups.** Pilot matching Serbian news articles, video reports and official statements to a sample of fatal crashes from 2025. Measure coverage and review effort. Show confirmed links in the popup for the corresponding `crash_id`.
