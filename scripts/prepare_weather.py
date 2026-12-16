"""Sample the CDS ERA5-Land de-accumulated hourly time series at crash locations."""

import argparse
from collections import defaultdict
from contextlib import ExitStack, closing
import csv
from datetime import datetime, timezone
import gzip
from io import TextIOWrapper
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from zipfile import ZipFile, is_zipfile
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import xarray as xr


FIELDS = ('crash_id', 'datetime', 'lon', 'lat', 'weather_status', 'weather_grid_lon',
          'weather_grid_lat', 'weather_hour_utc', 'weather_temperature_time_utc',
          'weather_temperature_c', 'weather_precipitation_mm', 'weather_snowfall_water_equiv_mm')
VARIABLES = ('t2m', 'tp', 'sf')
BELGRADE = ZoneInfo('Europe/Belgrade')


def read_region(path):
    variables = {}
    with TemporaryDirectory() as scratch, ExitStack() as stack:
        if is_zipfile(path):
            archive = stack.enter_context(ZipFile(path))
            files = []
            for member in archive.namelist():
                if member.lower().endswith('.nc'):
                    local = Path(scratch) / f'{len(files)}.nc'
                    local.write_bytes(archive.read(member))
                    files.append(local)
        else:
            files = [path]
        for file in files:
            ds = stack.enter_context(xr.open_dataset(file, engine='h5netcdf'))
            for name in VARIABLES:
                if name in ds:
                    field = ds[name].transpose('valid_time', 'latitude', 'longitude')
                    unit = field.attrs['units']
                    if (name == 't2m' and unit != 'K') or (name != 't2m' and not unit.startswith('m')):
                        raise ValueError(f'Unexpected units for {name}: {unit}')
                    variables[name] = field.load()
        if set(variables) != set(VARIABLES):
            raise ValueError(f'{path.name} must contain t2m, tp and sf')
        return xr.merge(variables.values(), join='exact')


def utc_time(value):
    local = datetime.fromisoformat(value)
    candidates = [local.replace(tzinfo=BELGRADE, fold=fold).astimezone(timezone.utc) for fold in (0, 1)]
    valid = {candidate for candidate in candidates
             if candidate.astimezone(BELGRADE).replace(tzinfo=None) == local}
    if len(valid) != 1:
        return None, 'ambiguous_local_time' if valid else 'nonexistent_local_time'
    return pd.Timestamp(valid.pop()).tz_localize(None), 'matched'


def sample_weather(dataset, crashes_by_cell):
    dates = dataset.indexes['valid_time']
    if not dates.is_unique:
        raise ValueError('ERA5-Land inputs contain duplicate hours')
    longitudes = {round(float(value) * 10): i for i, value in enumerate(dataset.longitude.values)}
    latitudes = {round(float(value) * 10): i for i, value in enumerate(dataset.latitude.values)}
    fields = {name: dataset[name].values for name in VARIABLES}
    for x in longitudes:
        for y in latitudes:
            for row in crashes_by_cell.pop((x, y), []):
                yield sample_crash(row, dates, fields, x, y, longitudes[x], latitudes[y])


def sample_crash(row, dates, fields, grid_lon, grid_lat, x, y):
    crash_utc, status = utc_time(row[1])
    if crash_utc is None:
        return (*row, status, *([None] * 7))
    hour = crash_utc.floor('h')
    nearest = (crash_utc + pd.Timedelta(minutes=30)).floor('h')
    # ERA5-Land labels each hourly precipitation amount by the end of its interval.
    index = dates.get_loc(hour + pd.Timedelta(hours=1))
    temperature = float(fields['t2m'][dates.get_loc(nearest), y, x]) - 273.15
    rain_and_snow, snowfall = (float(fields[name][index, y, x]) * 1000 for name in ('tp', 'sf'))
    if not np.isfinite([temperature, rain_and_snow, snowfall]).all():
        raise ValueError(f'Nonfinite weather value for {row[0]}')
    return (*row, status, grid_lon / 10, grid_lat / 10, hour.isoformat(timespec='milliseconds') + 'Z',
            nearest.isoformat(timespec='milliseconds') + 'Z', temperature,
            max(0.0, rain_and_snow), max(0.0, snowfall))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('year', type=int)
    parser.add_argument('output', type=Path)
    parser.add_argument('inputs', type=Path, nargs='+')
    args = parser.parse_args()
    with closing(sqlite3.connect(args.source.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        crashes = db.execute("""SELECT crash_id, datetime, lon, lat FROM crashes
                                WHERE year = ? AND geom IS NOT NULL AND coordinate_status != 'decimal_restored_review'
                                ORDER BY crash_id""", (args.year,)).fetchall()
    if not crashes:
        raise ValueError('No located crashes found for the requested year')
    by_cell = defaultdict(list)
    for row in crashes:
        by_cell[(round(row[2] * 10), round(row[3] * 10))].append(row)
    rows = [row for path in args.inputs for row in sample_weather(read_region(path), by_cell)]
    if by_cell:
        raise ValueError(f'ERA5-Land inputs do not cover {sum(map(len, by_cell.values())):,} crash coordinates')
    rows.sort(key=lambda row: row[0])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('wb') as output, gzip.GzipFile(fileobj=output, mode='wb', mtime=0) as compressed:
        with TextIOWrapper(compressed, encoding='utf-8', newline='') as text:
            writer = csv.writer(text, lineterminator='\n')
            writer.writerow(FIELDS)
            writer.writerows(rows)
    print(f'Prepared weather for {sum(row[4] == "matched" for row in rows):,} of {len(rows):,} crashes.')


if __name__ == '__main__':
    main()
