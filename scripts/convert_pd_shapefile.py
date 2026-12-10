"""Convert the Elections Canada polling-division shapefile to GeoJSON, clipped
to the City of Toronto.

The source shapefile (data-sources/byelection-2026/SHP 2/PD_CA_2025_EN.shp) is
national (~72k polling divisions) and projected in a Lambert Conformal Conic
CRS. This reprojects it to WGS84 / EPSG:4326 (what Leaflet expects) and keeps
only polling divisions that fall inside the City of Toronto, so the result is a
manageable base layer that the results mapper can join onto.

"Inside the City of Toronto" is decided by area overlap with the dissolved
city-ward boundary. A division is dropped only when a mere sliver of it (under
10% of its area) lies inside the city — i.e. it belongs to a neighbouring
municipality and just grazes the border. Lakeshore divisions are kept even though
their polygons extend well into Lake Ontario (past the ward shoreline), because a
substantial share of their area is still on Toronto land. Empirically the split is
clean: genuine outsiders sit under 5% overlap, lakeshore divisions at 35-90%, and
everything else at ~100%.

Usage:
    python scripts/convert_pd_shapefile.py \
        ["SHP 2/PD_CA_2025_EN.shp"] [city-wards.geojson] [out.geojson]
"""

import sys
from pathlib import Path

import geopandas as gpd

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
# Raw source data kept out of public/ so it is never bundled into the served site.
SOURCES = Path(__file__).resolve().parent.parent / "data-sources"

DEFAULT_SHP = SOURCES / "byelection-2026" / "SHP 2" / "PD_CA_2025_EN.shp"
DEFAULT_WARDS = DATA / "city-wards.geojson"
DEFAULT_OUT = DATA / "byelection-2026" / "polling-divisions.geojson"

WGS84 = "EPSG:4326"
# Statistics Canada Lambert, a metric equal-area-ish projection, for area tests.
METRIC = "EPSG:3347"
# Keep a division unless only a sliver of it is in the city. Set low so lakeshore
# divisions (much of whose area is open water, outside the ward shoreline) survive
# while neighbouring-municipality border grazers (<5% overlap) are dropped.
MIN_OVERLAP = 0.1

# Columns worth keeping on each feature. FED_NUM + PD_NUM are the join key the
# results mapper uses; the rest are useful context. SHAPE_Leng/Area and OBJECTID
# are dropped as projection-specific noise.
KEEP_COLS = ["FED_NUM", "PD_NUM", "PD_TYPE", "PD_NUM_SFX", "ADV_POLL_N"]


def main() -> None:
    args = sys.argv[1:]
    shp_path = Path(args[0]) if len(args) > 0 else DEFAULT_SHP
    wards_path = Path(args[1]) if len(args) > 1 else DEFAULT_WARDS
    out_path = Path(args[2]) if len(args) > 2 else DEFAULT_OUT

    print(f"Reading {shp_path} ...")
    pds = gpd.read_file(shp_path)
    print(f"  {len(pds)} polling divisions, CRS {pds.crs.name}")

    pds = pds.to_crs(WGS84)

    # Dissolve the City of Toronto wards into one boundary polygon.
    wards = gpd.read_file(wards_path).to_crs(WGS84)
    city = gpd.GeoDataFrame(geometry=[wards.union_all()], crs=WGS84)

    # Narrow to divisions that touch the city at all (spatially indexed), then
    # keep only those with majority area overlap. Area is measured in a metric
    # CRS so the fraction is meaningful.
    touching = pds.sjoin(city, predicate="intersects").drop(columns="index_right")
    cand = pds.loc[touching.index.unique()].to_crs(METRIC)
    city_m = city.to_crs(METRIC).geometry.iloc[0]
    frac = cand.geometry.intersection(city_m).area / cand.geometry.area
    toronto = cand[frac > MIN_OVERLAP].to_crs(WGS84).copy()
    print(f"  {len(toronto)} fall inside the City of Toronto")

    keep = [c for c in KEEP_COLS if c in toronto.columns]
    toronto = toronto[keep + ["geometry"]]

    out_path.parent.mkdir(parents=True, exist_ok=True)
    # COORDINATE_PRECISION trims coordinates to 6 decimals (~0.1 m), which keeps
    # the file small without visible loss at city scale.
    toronto.to_file(out_path, driver="GeoJSON", COORDINATE_PRECISION=6)
    size_kb = out_path.stat().st_size // 1024
    print(f"-> {out_path} ({len(toronto)} features, {size_kb} KB)")
    districts = sorted(toronto["FED_NUM"].unique()) if "FED_NUM" in toronto else []
    print(f"   federal districts present: {len(districts)}")


if __name__ == "__main__":
    main()
