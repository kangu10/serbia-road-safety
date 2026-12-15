"""The weather values and condition flags used by the static map and dashboard."""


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
