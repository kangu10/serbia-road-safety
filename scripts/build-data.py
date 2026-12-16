"""Build the read-only map assets from the cleaned crash GeoPackage."""
import argparse
from contextlib import closing
from datetime import date
import gzip
import json
from math import floor, isfinite
from pathlib import Path
import sqlite3
from struct import Struct
import subprocess
from tempfile import TemporaryDirectory

import geopandas as gpd
import h3
import pandas as pd
import pyogrio
from build_site_data import MUNICIPALITY_NAME, TYPE_CODES, write_site_data
from participant_data import PARTICIPANT_TYPES, register_participant_mask
from weather_data import weather_expressions


EPOCH = date(2015, 1, 1)
H3_RESOLUTIONS = range(4, 11)
CHUNKED_GRID_START = 9
GRID_TILE_DEGREES = .25
DETAILS_BLOCK_SIZE = 512
MIN_POINT_ZOOM = 4
MAX_POINT_ZOOM = 14
POPUP_WEATHER = (
    ('temperatureC', 1),
    ('rainMm', 2),
    ('snowfallWaterEquivalentMm', 2),
)
# The flags byte holds the mapped bit followed by the weather condition bits.
RECORD = Struct('<HBB')


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def write_overview(output, crashes):
    records = bytearray(len(crashes) * RECORD.size)
    rows = list(crashes[['day', 'severity', 'lon', 'lat', 'weather']].itertuples(index=False))
    for index, row in enumerate(rows):
        flags = (row.weather << 1) | int(pd.notna(row.lon))
        RECORD.pack_into(records, index * RECORD.size, row.day, row.severity, flags)
    (output / 'overview-index.bin.gz').write_bytes(gzip.compress(records, mtime=0))

    grids = output / 'grids'
    grids.mkdir(exist_ok=True)
    counts = {}
    tiles = {}
    for resolution in H3_RESOLUTIONS:
        features, tile_index = write_grid(grids, rows, resolution)
        counts[resolution] = len(features)
        if tile_index is not None:
            tiles[resolution] = tile_index
        if resolution == H3_RESOLUTIONS.start:
            lon, lat = zip(*(point for feature in features for point in feature['geometry']['coordinates'][0]))
            bounds = [[min(lon), min(lat)], [max(lon), max(lat)]]
    return counts, bounds, {'degrees': GRID_TILE_DEGREES, 'resolutions': tiles}


def write_grid(output, rows, resolution):
    chunked = resolution >= CHUNKED_GRID_START
    cell_record = Struct('<I' if chunked else '<H')
    no_location = (1 << (8 * cell_record.size)) - 1
    membership = bytearray(len(rows) * cell_record.size)
    cells = {}
    for index, row in enumerate(rows):
        cell_index = no_location
        if pd.notna(row.lon):
            cell = h3.latlng_to_cell(row.lat, row.lon, resolution)
            cell_index = cells.setdefault(cell, len(cells))
            if cell_index >= no_location:
                raise ValueError(f'H3 resolution {resolution} exceeds the cell-index limit')
        cell_record.pack_into(membership, index * cell_record.size, cell_index)

    features = []
    tiles = {}
    for cell, index in cells.items():
        ring = [[round(lon, 6), round(lat, 6)] for lat, lon in h3.cell_to_boundary(cell)]
        feature = {
            'type': 'Feature',
            'id': index,
            'properties': {'cell': cell, 'resolution': resolution, 'count': 0},
            'geometry': {'type': 'Polygon', 'coordinates': [ring + [ring[0]]]},
        }
        features.append(feature)
        if chunked:
            lat, lon = h3.cell_to_latlng(cell)
            tile = (floor(lon / GRID_TILE_DEGREES), floor(lat / GRID_TILE_DEGREES))
            tiles.setdefault(tile, []).append(feature)

    if chunked:
        directory = output / str(resolution)
        directory.mkdir(exist_ok=True)
        for (x, y), features_in_tile in tiles.items():
            write_geometry(directory / f'{x}-{y}.json.gz', features_in_tile)
    else:
        write_geometry(output / f'{resolution}.json.gz', features)
    (output / f'{resolution}.bin.gz').write_bytes(gzip.compress(membership, mtime=0))
    print(f'H3 resolution {resolution}: {len(cells):,} occupied cells', flush=True)
    return features, {'indexSize': cell_record.size, 'tiles': sorted(tiles)} if chunked else None


def write_geometry(path, features):
    geometry = compact_json({'type': 'FeatureCollection', 'features': features})
    path.write_bytes(gzip.compress(geometry, mtime=0))


def crash_view_bounds(points):
    # A few misplaced points should not determine the starting view.
    trim = .005 if len(points) >= 200 else 0
    return points[['lon', 'lat']].quantile([trim, 1 - trim]).to_numpy().tolist() if len(points) else None


def municipality_view_bounds(crashes, municipality_count):
    bounds = [None] * municipality_count
    mapped = crashes.dropna(subset=['lon', 'lat'])
    for municipality, points in mapped.groupby('municipality'):
        bounds[municipality] = crash_view_bounds(points)
    return bounds


def write_details(output, connection):
    details = output / 'details'
    details.mkdir(exist_ok=True)
    temperature, rain, snowfall, _ = weather_expressions(connection, 'c.')
    rows = connection.execute(f'''
        SELECT c.fid, c.crash_id, c.datetime, c.municipality,
               c.coordinate_status, c.lon, c.lat, c.type_en,
               {temperature}, {rain}, {snowfall},
               d.participants_en, d.details_en, d.participants, d.details
        FROM crashes c JOIN crash_details d USING (crash_id)
        WHERE c.geom IS NOT NULL
        ORDER BY c.fid, d.source_row
    ''')
    payload = {}
    current_block = None
    for row in rows:
        fid, crash_id, when, municipality, status, lon, lat, type_en, *values = row
        block = fid // DETAILS_BLOCK_SIZE
        if current_block is not None and block != current_block:
            (details / f'{current_block}.json.gz').write_bytes(gzip.compress(compact_json(payload), mtime=0))
            payload = {}
        current_block = block
        if fid not in payload:
            info = payload[fid] = {
                'id': crash_id, 'when': when[:16], 'place': municipality, 'location': status,
                'coordinates': [round(lon, 7), round(lat, 7)], 'type': type_en, 'details': [],
            }
            weather = {
                key: round(value, decimals) or 0
                for (key, decimals), value in zip(POPUP_WEATHER, values)
                if value is not None and isfinite(value)
            }
            if weather.get('snowfallWaterEquivalentMm') == 0:
                del weather['snowfallWaterEquivalentMm']
            if weather:
                info['weather'] = weather
        info = payload[fid]
        descriptions = values[len(POPUP_WEATHER):]
        if descriptions not in info['details']:
            info['details'].append(descriptions)
    if payload:
        (details / f'{current_block}.json.gz').write_bytes(gzip.compress(compact_json(payload), mtime=0))


def write_points(output, crashes):
    mapped = crashes.dropna(subset=['lon', 'lat'])
    points = gpd.GeoDataFrame(
        mapped[['crash', 'day', 'severity', 'municipality', 'weather', 'participants']],
        geometry=gpd.points_from_xy(mapped.lon, mapped.lat), crs='EPSG:4326',
    )
    archive = output / 'crashes.pmtiles'
    pyogrio.write_dataframe(
        points, archive, driver='PMTiles', layer='crashes',
        dataset_options={'MINZOOM': str(MIN_POINT_ZOOM), 'MAXZOOM': str(MAX_POINT_ZOOM), 'BUFFER': '64',
                         'MAX_SIZE': '10000000', 'MAX_FEATURES': str(len(points) + 1)},
    )
    verify_points(archive, mapped)


def verify_points(archive, mapped):
    with TemporaryDirectory(dir=archive.parent) as directory:
        expected = Path(directory) / 'crashes.json'
        expected.write_bytes(compact_json([
            [crash, [municipality, weather, participants]]
            for crash, municipality, weather, participants in
            mapped[['crash', 'municipality', 'weather', 'participants']].itertuples(index=False, name=None)
        ]))
        subprocess.run(['node', str(Path(__file__).with_name('verify-point-tiles.mjs')), str(archive), str(expected)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'public' / 'data')
    parser.add_argument('--overview-only', action='store_true', help='Rebuild the H3 grids from the same source without re-encoding crash points')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    with closing(sqlite3.connect(args.source.resolve(strict=True).as_uri() + '?mode=ro', uri=True)) as connection:
        register_participant_mask(connection)
        _, _, _, weather_mask = weather_expressions(connection)
        crashes = pd.read_sql_query(
            f'SELECT fid AS crash, datetime, lon, lat, type_en, city, coordinate_status, '
            f'{MUNICIPALITY_NAME} AS municipality, {weather_mask} AS weather, '
            'participant_mask(participants_en) AS participants FROM crashes ORDER BY fid',
            connection,
        )
        dates = pd.to_datetime(crashes['datetime'], format='mixed')
        crashes['day'] = (dates.dt.normalize() - pd.Timestamp(EPOCH)).dt.days.astype('int32')
        crashes['severity'] = crashes['type_en'].map(TYPE_CODES).astype('int32')
        if not args.overview_only:
            write_details(args.output, connection)

    municipalities = sorted(crashes['municipality'].unique())
    crashes['municipality'] = pd.Categorical(crashes['municipality'], categories=municipalities).codes.astype('int32')
    # Exclude uncertain locations from the overview and point display while retaining the crash rows and tile archive.
    needs_review = crashes['coordinate_status'].eq('decimal_restored_review')
    map_crashes = crashes.assign(lon=crashes['lon'].mask(needs_review), lat=crashes['lat'].mask(needs_review))
    excluded_point_ids = crashes.loc[needs_review, 'crash'].tolist()
    point_tile_count = int(crashes[['lon', 'lat']].notna().all(axis=1).sum())
    belgrade_ids = sorted(crashes.loc[crashes['city'].eq('BEOGRAD'), 'municipality'].unique().tolist())
    belgrade_points = map_crashes[map_crashes['municipality'].isin(belgrade_ids)].dropna(subset=['lon', 'lat'])

    metadata = {
        'firstDate': dates.min().date().isoformat(), 'lastDate': dates.max().date().isoformat(),
        'epoch': EPOCH.isoformat(), 'total': len(crashes),
        'mapped': int(map_crashes[['lon', 'lat']].notna().all(axis=1).sum()),
        'pointTileCount': point_tile_count, 'excludedPointIds': excluded_point_ids,
        'weatherFilter': bool(crashes['weather'].any()),
        'participantTypes': [list(entry) for entry in PARTICIPANT_TYPES.values()],
        'detailsBlockSize': DETAILS_BLOCK_SIZE,
        'source': 'https://data.gov.rs/sr/datasets/5ccbf4597de2722e5424fe97/',
        'municipalities': municipalities, 'municipalityBounds': municipality_view_bounds(map_crashes, len(municipalities)),
        'belgrade': {'municipalities': belgrade_ids, 'bounds': crash_view_bounds(belgrade_points)},
    }
    participant_index = crashes['participants'].to_numpy(dtype='u1').tobytes()
    participant_path = args.output / 'participant-index.bin.gz'
    if args.overview_only:
        existing = json.loads((args.output / 'catalog.json').read_text(encoding='utf-8'))
        same_catalog = all(existing.get(key) == metadata[key] for key in ('firstDate', 'lastDate', 'epoch', 'total', 'municipalities'))
        if not same_catalog or existing.get('pointTileCount', existing['mapped']) != point_tile_count:
            raise ValueError('The existing point tiles do not match the crash catalog. Run a full build.')
        if metadata['weatherFilter'] or existing.get('weatherFilter'):
            flags = gzip.decompress((args.output / 'overview-index.bin.gz').read_bytes())[3::RECORD.size]
            if bytes(flag >> 1 for flag in flags) != bytes(crashes['weather']):
                raise ValueError('The weather classifications changed. Run a full build.')
        if (existing.get('participantTypes') != metadata['participantTypes'] or not participant_path.exists()
                or gzip.decompress(participant_path.read_bytes()) != participant_index):
            raise ValueError('The participant classifications changed. Run a full build.')
    else:
        write_points(args.output, crashes)
        participant_path.write_bytes(gzip.compress(participant_index, mtime=0))

    metadata['grids'], metadata['overviewBounds'], metadata['gridTiles'] = write_overview(args.output, map_crashes)
    municipality_index = crashes['municipality'].to_numpy(dtype='<u2').tobytes()
    (args.output / 'municipality-index.bin.gz').write_bytes(gzip.compress(municipality_index, mtime=0))
    if not args.overview_only:
        write_site_data(args.source, args.output)
    (args.output / 'catalog.json').write_bytes(compact_json(metadata))
    print(f"Prepared map assets for {metadata['total']:,} crashes", flush=True)


if __name__ == '__main__':
    main()
