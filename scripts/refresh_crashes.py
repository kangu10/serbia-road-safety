"""Import cumulative releases from data.gov.rs and rebuild the Pages data."""

import argparse
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime
import gzip
from hashlib import sha1
from io import BytesIO
import json
from math import isfinite
from pathlib import Path
import re
import shutil
from struct import pack, unpack_from
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from zipfile import ZipFile
from weather_data import apply_weather_supplements


SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
BASELINE = ROOT / 'public/data/serbia-crash-atlas-gpkg.zip'
BASELINE_YEAR = 2025
PORTAL = 'https://data.gov.rs/api/1/datasets/5ccbf4597de2722e5424fe97/'
SEVERITIES = {
    'Sa mat.stetom': 'Property-damage-only crash',
    'Sa povredjenim': 'Injury crash',
    'Sa poginulim': 'Fatal crash',
}


def fetch(url):
    request = Request(url, headers={'User-Agent': 'Serbia-Road-Safety-data-refresh', 'Cache-Control': 'no-cache'})
    with urlopen(request, timeout=90) as response:
        return response.read()


def find_releases():
    releases = {}
    for resource in json.loads(fetch(PORTAL))['resources']:
        if resource['type'] != 'main' or resource['format'].lower() != 'xlsx':
            continue
        match = re.search(r'\b(20\d{2})\b', resource['title'])
        if not match or int(match[1]) <= BASELINE_YEAR:
            continue
        year = int(match[1])
        checksum = resource['checksum']
        url = urlsplit(resource['url'])
        if (url.scheme, url.netloc) != ('https', 'data.gov.rs') or checksum['type'] != 'sha1':
            raise ValueError(f'Unexpected download metadata for {year}')
        cutoff = re.search(r'\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b', resource['title'])
        end = date(year, int(cutoff[2]), int(cutoff[1])) if cutoff else date(year, 12, 31)
        release = {'year': year, 'through': end.isoformat(), 'url': url.geturl(),
                   'sha1': checksum['value'], 'modified': resource['last_modified']}
        previous = releases.get(year)
        if not previous or (release['through'], release['modified']) > (previous['through'], previous['modified']):
            releases[year] = release
    if not releases or sorted(releases) != list(range(BASELINE_YEAR + 1, max(releases) + 1)):
        raise ValueError('Portal is missing a year after the curated baseline')
    return [releases[year] for year in sorted(releases)]


def release_index(releases):
    return {str(release['year']): {'sha1': release['sha1'], 'through': release['through']} for release in releases}


def plan_refresh(args):
    releases = find_releases()
    latest = release_index(releases)
    published = json.loads(fetch(args.published_catalog)).get('portalReleases', {}) if args.published_catalog else {}
    for year, previous in published.items():
        if year not in latest or latest[year]['through'] < previous['through']:
            raise ValueError(f'Portal coverage for {year} moved backwards')
    changed = args.force or latest != published
    print(f'Portal records through {releases[-1]["through"]}. Refresh: {changed}')
    args.plan.write_text(json.dumps(releases), encoding='utf-8')
    if args.github_output:
        with args.github_output.open('a', encoding='utf-8') as output:
            print(f'changed={str(changed).lower()}', file=output)


def read_workbook(release):
    from openpyxl import load_workbook

    data = fetch(release['url'])
    if sha1(data).hexdigest() != release['sha1']:
        raise ValueError(f'Workbook checksum changed during download for {release["year"]}')
    book = load_workbook(BytesIO(data), read_only=True, data_only=True)
    try:
        if len(book.worksheets) != 1:
            raise ValueError('Expected a single crash worksheet')
        groups = defaultdict(list)
        first, last = date(release['year'], 1, 1), date.fromisoformat(release['through'])
        for source_row, row in enumerate(book.active.values, 1):
            if all(value is None for value in row):
                continue
            if len(row) != 9 or not isinstance(row[0], int):
                raise ValueError(f'Unexpected workbook layout at row {source_row}')
            crash, city, municipality, timestamp, lon, lat, severity, participants, detail = row
            when = datetime.strptime(timestamp, '%d.%m.%Y,%H:%M')
            if not first <= when.date() <= last or severity not in SEVERITIES or not city or not municipality:
                raise ValueError(f'Unexpected crash data at row {source_row}')
            groups[crash].append((source_row, city.strip(), municipality.strip(), when, lon, lat,
                                  severity, (participants or '').strip(), (detail or '').strip()))
        if not groups:
            raise ValueError('The crash workbook is empty')
        return groups
    finally:
        book.close()


def parse_coordinate(value):
    try:
        return float(str(value).strip().replace(',', '.'))
    except ValueError:
        return float('nan')


def install_geometry_functions(connection):
    # The GeoPackage's existing RTree triggers call GDAL's geometry functions.
    connection.create_scalar_function('ST_IsEmpty', lambda blob: int(blob is None), 1)
    for suffix, offset in (('X', 13), ('Y', 21)):
        for prefix in ('Min', 'Max'):
            connection.create_scalar_function(f'ST_{prefix}{suffix}',
                lambda blob, offset=offset: unpack_from('<d', blob, offset)[0] if blob else None, 1)


def import_releases(source, releases):
    from apsw import Connection
    from shapely import prepare, union_all
    from shapely.geometry import shape

    boundary_data = json.loads(gzip.decompress((SCRIPTS / 'serbia-kosovo-boundary.geojson.gz').read_bytes()))
    boundary = union_all([shape(feature['geometry']) for feature in boundary_data['features']])
    prepare(boundary)
    with closing(Connection(str(source))) as connection:
        install_geometry_functions(connection)
        connection.execute('PRAGMA foreign_keys = ON')
        connection.execute('PRAGMA cache_size = -131072')
        with connection:
            write_crashes(connection, releases, boundary)


def write_crashes(connection, releases, boundary):
    lookups = connection.execute('SELECT DISTINCT participants, participants_en, details, details_en FROM crash_details')
    translations = {(participants, detail): (participants_en, detail_en)
                    for participants, participants_en, detail, detail_en in lookups}
    participant_labels = {key[0]: value[0] for key, value in translations.items()}
    for release in releases:
        write_release(connection, release, boundary, translations, participant_labels)
    apply_weather_supplements(connection)
    connection.execute("""
        UPDATE gpkg_contents SET min_x = (SELECT min(lon) FROM crashes),
            max_x = (SELECT max(lon) FROM crashes), min_y = (SELECT min(lat) FROM crashes),
            max_y = (SELECT max(lat) FROM crashes), last_change = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE table_name = 'crashes'
    """)
    if connection.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('GeoPackage contains unlinked crash details')
    counts = connection.execute("""SELECT
        (SELECT count(geom) FROM crashes), (SELECT count(*) FROM rtree_crashes_geom),
        (SELECT sum(source_rows) FROM crashes), (SELECT count(*) FROM crash_details)
    """).fetchone()
    if counts[0] != counts[1] or counts[2] != counts[3]:
        raise ValueError(f'GeoPackage spatial index or detail count mismatch: {counts}')


def write_release(connection, release, boundary, translations, participant_labels):
    from shapely import Point, covers

    groups = read_workbook(release)
    year, source_file = release['year'], Path(urlsplit(release['url']).path).name
    crashes, details = [], []
    outside = unlocated = 0
    for crash, rows in sorted(groups.items()):
        _, city, municipality, when, source_lon, source_lat, severity, _, _ = rows[0]
        if any(row[1:7] != rows[0][1:7] for row in rows[1:]):
            raise ValueError(f'Conflicting crash fields in {year} for ID {crash}')
        lon, lat = parse_coordinate(source_lon), parse_coordinate(source_lat)
        geometry = None
        if isfinite(lon) and isfinite(lat) and abs(lon) <= 180 and abs(lat) <= 90 and (lon or lat):
            if not covers(boundary, Point(lon, lat)):
                outside += 1
                continue
            geometry = pack('<2sBBiBI2d', b'GP', 0, 1, 4326, 1, 1, lon, lat)
        else:
            lon = lat = None
            unlocated += 1
        crash_id, severity_en = f'{year}-{crash}', SEVERITIES[severity]
        descriptions = []
        for source_row, *_, participants, detail in rows:
            participants_en, detail_en = translations.get((participants, detail), (participant_labels.get(participants, participants), detail))
            descriptions.append((participants, participants_en, detail, detail_en))
            details.append((crash_id, source_file, source_row, str(source_lon or ''), str(source_lat or ''),
                            severity, severity_en, participants, participants_en, detail, detail_en))
        grouped = ['\n'.join(dict.fromkeys(value for value in column if value)) for column in zip(*descriptions)]
        crashes.append((geometry, crash_id, crash, year, city, municipality, when.isoformat(timespec='milliseconds'),
                        lon, lat, 'original' if geometry else 'unlocated', severity, severity_en,
                        *grouped, len(rows), 'not_available'))
    if not crashes:
        raise ValueError(f'No usable crashes after applying the boundary for {year}')
    print(f'{year}: inserting {len(crashes):,} crashes and {len(details):,} source rows.', flush=True)
    connection.executemany('''
        INSERT INTO crashes (geom, crash_id, id, year, city, municipality, datetime, lon, lat, coordinate_status,
            type, type_en, participants, participants_en, details, details_en, source_rows, weather_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', crashes)
    connection.executemany('''
        INSERT INTO crash_details (crash_id, source_file, source_row, source_lon, source_lat,
            type, type_en, participants, participants_en, details, details_en)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', details)
    print(f'{year}: {outside} outside the mapped area and {unlocated} kept without a location.', flush=True)


def build_refresh(args):
    releases = json.loads(args.plan.read_text(encoding='utf-8'))
    with TemporaryDirectory() as directory:
        directory = Path(directory)
        with ZipFile(BASELINE) as archive:
            source = Path(archive.extract('serbia-crash-atlas.gpkg', directory))
        import_releases(source, releases)
        generated = directory / 'data'
        subprocess.run([sys.executable, str(SCRIPTS / 'build-data.py'), str(source), '--output', str(generated)], check=True)
        catalog_path = generated / 'catalog.json'
        catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
        catalog['portalReleases'] = release_index(releases)
        catalog['sourceThrough'] = releases[-1]['through']
        catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        shutil.copytree(generated, args.output, dirs_exist_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    check = commands.add_parser('check')
    check.add_argument('--plan', type=Path, required=True)
    check.add_argument('--published-catalog')
    check.add_argument('--github-output', type=Path)
    check.add_argument('--force', action='store_true')
    check.set_defaults(run=plan_refresh)
    build = commands.add_parser('build')
    build.add_argument('--plan', type=Path, required=True)
    build.add_argument('--output', type=Path, required=True)
    build.set_defaults(run=build_refresh)
    options = parser.parse_args()
    options.run(options)
