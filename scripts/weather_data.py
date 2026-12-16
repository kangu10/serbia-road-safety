"""The weather values and condition flags used by the static map and dashboard."""

import csv
import gzip
from pathlib import Path


def apply_weather_supplements(connection):
    directory = Path(__file__).with_name('weather')
    for path in sorted(directory.glob('*.csv.gz')):
        with gzip.open(path, 'rt', encoding='utf-8', newline='') as source:
            count_before = connection.total_changes()
            connection.executemany("""
                UPDATE crashes SET weather_status = :weather_status, weather_grid_lon = :weather_grid_lon,
                    weather_grid_lat = :weather_grid_lat, weather_hour_utc = :weather_hour_utc,
                    weather_temperature_time_utc = :weather_temperature_time_utc,
                    weather_temperature_c = :weather_temperature_c,
                    weather_precipitation_mm = :weather_precipitation_mm,
                    weather_snowfall_water_equiv_mm = :weather_snowfall_water_equiv_mm
                WHERE crash_id = :crash_id AND datetime = :datetime AND lon = :lon AND lat = :lat
                    AND weather_status = 'not_available'
            """, ({key: value if value != '' else None for key, value in row.items()} for row in csv.DictReader(source)))
            print(f'{path.name}: applied {connection.total_changes() - count_before:,} weather records.', flush=True)


def weather_expressions(connection, prefix=''):
    columns = {row[1] for row in connection.execute('PRAGMA table_info(crashes)')}

    def field(name):
        return f'{prefix}{name}' if name in columns else 'NULL'

    temperature = field('weather_temperature_c')
    total = field('weather_precipitation_mm')
    snowfall = field('weather_snowfall_water_equiv_mm')
    # Separate the liquid amount from the snowfall water equivalent before rounding for display.
    rain = f'round(max(0, {total} - {snowfall}), 2)'
    snow = f'round({snowfall}, 2)'
    # 0 = unknown, 1 = dry, 2 = rain, 4 = snow, 6 = rain and snow.
    mask = f"""CASE
        WHEN {rain} IS NULL OR {snow} IS NULL THEN 0
        WHEN {rain} = 0 AND {snow} = 0 THEN 1
        ELSE 2 * ({rain} > 0) + 4 * ({snow} > 0)
    END"""
    return temperature, rain, snow, mask
