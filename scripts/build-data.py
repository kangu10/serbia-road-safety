"""Build the read-only map assets from the cleaned crash GeoPackage."""
import argparse
from contextlib import closing
from datetime import date
import gzip
import json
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


EPOCH = date(2015, 1, 1)
H3_RESOLUTIONS = range(4, 9)
NO_LOCATION = 65535
DETAILS_BLOCK_SIZE = 512
MIN_POINT_ZOOM = 4
MAX_POINT_ZOOM = 14
# The overview worker reads the same day, severity and mapped fields.
RECORD = Struct('<HBB')
CELL_INDEX = Struct('<H')


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def write_overview(output, crashes):
    records = bytearray(len(crashes) * RECORD.size)
    rows = list(crashes[['day', 'severity', 'lon', 'lat']].itertuples(index=False))
    for index, row in enumerate(rows):
        RECORD.pack_into(records, index * RECORD.size, row.day, row.severity, int(pd.notna(row.lon)))
    (output / 'overview-index.bin.gz').write_bytes(gzip.compress(records, mtime=0))

    grids = output / 'grids'
    grids.mkdir(exist_ok=True)
    counts = {}
    for resolution in H3_RESOLUTIONS:
        features = write_grid(grids, rows, resolution)
        counts[resolution] = len(features)
        if resolution == H3_RESOLUTIONS.start:
            lon, lat = zip(*(point for feature in features for point in feature['geometry']['coordinates'][0]))
            bounds = [[min(lon), min(lat)], [max(lon), max(lat)]]
    return counts, bounds


def write_grid(output, rows, resolution):
    membership = bytearray(len(rows) * CELL_INDEX.size)
    cells = {}
    for index, row in enumerate(rows):
        cell_index = NO_LOCATION
        if pd.notna(row.lon):
            cell = h3.latlng_to_cell(row.lat, row.lon, resolution)
            cell_index = cells.setdefault(cell, len(cells))
            if cell_index >= NO_LOCATION:
                raise ValueError(f'H3 resolution {resolution} exceeds the cell-index limit')
        CELL_INDEX.pack_into(membership, index * CELL_INDEX.size, cell_index)

    features = []
    for cell, index in cells.items():
        ring = [[round(lon, 6), round(lat, 6)] for lat, lon in h3.cell_to_boundary(cell)]
        features.append({
            'type': 'Feature',
            'id': index,
            'properties': {'cell': cell, 'resolution': resolution, 'count': 0},
            'geometry': {'type': 'Polygon', 'coordinates': [ring + [ring[0]]]},
        })
    geometry = compact_json({'type': 'FeatureCollection', 'features': features})
    (output / f'{resolution}.json.gz').write_bytes(gzip.compress(geometry, mtime=0))
    (output / f'{resolution}.bin.gz').write_bytes(gzip.compress(membership, mtime=0))
    print(f'H3 resolution {resolution}: {len(cells):,} occupied cells', flush=True)
    return features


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
    rows = connection.execute('''
        SELECT c.fid, c.crash_id, c.datetime, c.municipality,
               c.coordinate_status, c.lon, c.lat, c.type_en,
               d.participants_en, d.details_en, d.participants, d.details
        FROM crashes c JOIN crash_details d USING (crash_id)
        WHERE c.geom IS NOT NULL
        ORDER BY c.fid, d.source_row
    ''')
    payload = {}
    current_block = None
    for row in rows:
        fid, crash_id, when, municipality, status, lon, lat, type_en, *descriptions = row
        block = fid // DETAILS_BLOCK_SIZE
        if current_block is not None and block != current_block:
            (details / f'{current_block}.json.gz').write_bytes(gzip.compress(compact_json(payload), mtime=0))
            payload = {}
        current_block = block
        info = payload.setdefault(fid, {
            'id': crash_id, 'when': when[:16], 'place': municipality, 'location': status,
            'coordinates': [round(lon, 7), round(lat, 7)], 'type': type_en, 'details': [],
        })
        if descriptions not in info['details']:
            info['details'].append(descriptions)
    if payload:
        (details / f'{current_block}.json.gz').write_bytes(gzip.compress(compact_json(payload), mtime=0))


def write_points(output, crashes):
    mapped = crashes.dropna(subset=['lon', 'lat'])
    points = gpd.GeoDataFrame(
        mapped[['crash', 'day', 'severity', 'municipality']],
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
        expected.write_bytes(compact_json(mapped[['crash', 'municipality']].to_numpy().tolist()))
        subprocess.run(['node', str(Path(__file__).with_name('verify-point-tiles.mjs')), str(archive), str(expected)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'public' / 'data')
    parser.add_argument('--overview-only', action='store_true', help='Rebuild the H3 grids from the same source without re-encoding crash points')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    with closing(sqlite3.connect(args.source.resolve(strict=True).as_uri() + '?mode=ro', uri=True)) as connection:
        crashes = pd.read_sql_query(
            f'SELECT fid AS crash, datetime, lon, lat, type_en, city, {MUNICIPALITY_NAME} AS municipality FROM crashes ORDER BY fid',
            connection,
        )
        dates = pd.to_datetime(crashes['datetime'], format='mixed')
        crashes['day'] = (dates.dt.normalize() - pd.Timestamp(EPOCH)).dt.days.astype('int32')
        crashes['severity'] = crashes['type_en'].map(TYPE_CODES).astype('int32')
        if not args.overview_only:
            write_details(args.output, connection)

    municipalities = sorted(crashes['municipality'].unique())
    crashes['municipality'] = pd.Categorical(crashes['municipality'], categories=municipalities).codes.astype('int32')
    belgrade_ids = sorted(crashes.loc[crashes['city'].eq('BEOGRAD'), 'municipality'].unique().tolist())
    belgrade_points = crashes[crashes['municipality'].isin(belgrade_ids)].dropna(subset=['lon', 'lat'])

    metadata = {
        'firstDate': dates.min().date().isoformat(), 'lastDate': dates.max().date().isoformat(),
        'epoch': EPOCH.isoformat(), 'total': len(crashes),
        'mapped': int(crashes['lon'].notna().sum()), 'detailsBlockSize': DETAILS_BLOCK_SIZE,
        'source': 'https://data.gov.rs/sr/datasets/5ccbf4597de2722e5424fe97/',
        'municipalities': municipalities, 'municipalityBounds': municipality_view_bounds(crashes, len(municipalities)),
        'belgrade': {'municipalities': belgrade_ids, 'bounds': crash_view_bounds(belgrade_points)},
    }
    if args.overview_only:
        existing = json.loads((args.output / 'catalog.json').read_text(encoding='utf-8'))
        if any(existing.get(key) != metadata[key] for key in ('firstDate', 'lastDate', 'epoch', 'total', 'mapped', 'municipalities')):
            raise ValueError('The existing point tiles do not match the crash catalog. Run a full build.')
    else:
        write_points(args.output, crashes)

    metadata['grids'], metadata['overviewBounds'] = write_overview(args.output, crashes)
    municipality_index = crashes['municipality'].to_numpy(dtype='<u2').tobytes()
    (args.output / 'municipality-index.bin.gz').write_bytes(gzip.compress(municipality_index, mtime=0))
    if not args.overview_only:
        write_site_data(args.source, args.output)
    (args.output / 'catalog.json').write_bytes(compact_json(metadata))
    print(f"Prepared map assets for {metadata['total']:,} crashes", flush=True)


if __name__ == '__main__':
    main()
