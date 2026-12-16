"""Build the static analytics payload and GeoPackage download."""

from contextlib import closing
import gzip
import json
from pathlib import Path
import sqlite3
from zipfile import ZIP_DEFLATED, ZipFile
from participant_data import register_participant_mask
from weather_data import weather_expressions


TYPE_CODES = {
    'Property-damage-only crash': 0,
    'Injury crash': 1,
    'Fatal crash': 2,
}
MUNICIPALITY_NAME = "coalesce(nullif(trim(municipality), ''), 'Unknown')"


def write_analytics(connection, output):
    register_participant_mask(connection)
    first, last = connection.execute(
        'SELECT min(substr(datetime, 1, 10)), max(substr(datetime, 1, 10)) FROM crashes'
    ).fetchone()
    names = connection.execute(f'SELECT DISTINCT {MUNICIPALITY_NAME} FROM crashes')
    municipalities = sorted(name for (name,) in names)
    municipality_ids = {name: index for index, name in enumerate(municipalities)}
    _, _, _, weather_mask = weather_expressions(connection)
    groups = connection.execute(f'''
        SELECT CAST(julianday(substr(datetime, 1, 10)) - julianday(?) AS INTEGER),
               {MUNICIPALITY_NAME}, type_en, {weather_mask} AS weather,
               participant_mask(participants_en) AS participants, count(*)
        FROM crashes
        GROUP BY 1, 2, 3, 4, 5
        ORDER BY 1, 2, 4, 5, 3
    ''', (first,))
    daily_counts = {}
    for day, name, severity, weather, participants, count in groups:
        counts = daily_counts.setdefault((day, municipality_ids[name], weather, participants), [0, 0, 0])
        counts[TYPE_CODES[severity]] = count
    payload = {
        'firstDate': first, 'lastDate': last, 'municipalities': municipalities,
        'rows': [
            [day, municipality, *counts, weather, participants]
            for (day, municipality, weather, participants), counts in daily_counts.items()
        ],
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    (output / 'analytics.json.gz').write_bytes(gzip.compress(raw, mtime=0))


def write_download(source, output):
    target = output / 'serbia-crash-atlas-gpkg.zip'
    temporary = target.with_suffix('.tmp')
    try:
        with ZipFile(temporary, 'w', compression=ZIP_DEFLATED) as archive:
            archive.write(source, 'serbia-crash-atlas.gpkg')
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def write_site_data(source, output):
    source = source.resolve(strict=True)
    output.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as connection:
        write_analytics(connection, output)
    write_download(source, output)


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'public' / 'data')
    args = parser.parse_args()
    write_site_data(args.source, args.output)
