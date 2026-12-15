"""Add road kilometres by crash-reporting municipality to the Analytics data."""

import argparse
import json
from pathlib import Path

import numpy as np
import pyogrio
import shapely


BASELINES = Path(__file__).resolve().parents[1] / 'public/data/municipality-baselines.json'
BOUNDARY_LAYER = 'gis_osm_adminareas_a_free'
CYRILLIC = 'АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШ'
LATIN = 'A B V G D Đ E Ž Z I J K L LJ M N NJ O P R S T Ć U F H C Č DŽ Š'.split()
TRANSLITERATION = str.maketrans(dict(zip(CYRILLIC, LATIN)))
# These names occur at more than one boundary level or in more than one city.
BOUNDARY_OVERRIDES = {
    'PALILULA': '7737269',   # Belgrade, with Niš's Palilula included in NIŠ.
    'POŽAREVAC': '2870055',  # City-wide, including Kostolac.
    'UŽICE': '2872863',     # City-wide, including Sevojno.
    'VRANJE': '2190516',    # City-wide, including Vranjska Banja.
}


def read_municipalities(path, baselines):
    boundaries = pyogrio.read_dataframe(
        path, layer=BOUNDARY_LAYER, columns=['osm_id', 'name'],
        where="fclass IN ('admin_level7', 'admin_level8')",
    ).to_crs(32634)
    names = boundaries['name'].str.upper().str.translate(TRANSLITERATION)
    names = names.str.replace(r'^(GRADSKA OPŠTINA|OPŠTINA|GRAD) ', '', regex=True)
    municipalities = {}
    for name in baselines:
        override = BOUNDARY_OVERRIDES.get(name)
        matches = boundaries.loc[boundaries['osm_id'].eq(override) if override else names.eq(name)]
        if len(matches) != 1:
            raise ValueError(f'Expected one boundary for {name}, found {len(matches)}')
        municipalities[name] = matches.geometry.iloc[0]

    municipalities['NIŠ'] = municipalities['NIŠ'].difference(municipalities['NIŠKA BANJA'])
    return municipalities


def measured_lengths(roads, municipalities):
    road_index = shapely.STRtree(roads)
    full_lengths = shapely.length(roads)
    assigned = np.zeros(len(roads))
    lengths = {}
    for name, polygon in municipalities.items():
        shapely.prepare(polygon)
        hits = road_index.query(polygon, predicate='intersects')
        inside = shapely.covers(polygon, roads[hits])
        metres = full_lengths[hits].copy()
        metres[~inside] = shapely.length(shapely.intersection(polygon, roads[hits[~inside]]))
        assigned[hits] += metres
        total = float(metres.sum() / 1_000)
        if not total > 0:
            raise ValueError(f'No road length found for {name}')
        lengths[name] = round(total, 3)

    outside = np.maximum(full_lengths - assigned, 0).sum() / 1_000
    shared = np.maximum(assigned - full_lengths, 0).sum() / 1_000
    print(f'{sum(lengths.values()):,.3f} km across {len(lengths)} municipalities')
    print(f'{outside:,.3f} km outside the chart boundaries, {shared:,.3f} km measured in multiple municipalities')
    return lengths


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('roads', type=Path, help='Cleaned road network GeoPackage')
    parser.add_argument('boundaries', type=Path, help='Geofabrik Serbia GeoPackage')
    args = parser.parse_args()

    data = json.loads(BASELINES.read_text(encoding='utf-8'))
    municipalities = read_municipalities(args.boundaries, data['municipalities'])
    roads = pyogrio.read_dataframe(
        args.roads, columns=[], where="fclass <> 'bridleway' OR fclass IS NULL",
    ).to_crs(32634)
    lengths = measured_lengths(roads.geometry.to_numpy(), municipalities)
    for name, length in lengths.items():
        data['municipalities'][name]['roadKm'] = length

    BASELINES.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
