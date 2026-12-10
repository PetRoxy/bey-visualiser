"""Build an area-weighted crosswalk from census tracts to a polling boundary.

Census tracts and polling divisions (municipal voting subdivisions or federal
polling divisions) are both areal units, but they don't nest — a tract straddles
several polls and vice versa. This computes their geometric intersection and, for
every overlapping (tract, poll) pair, two weights:

  w_tract = intersection_area / tract_area
      the share of a tract that falls in this poll. Summing `value * w_tract`
      over the tracts that touch a poll apportions a tract-level COUNT (people,
      dwellings) onto the poll, assuming the count is spread evenly across the
      tract. A tract's w_tract values sum to 1 across the polls it touches.

  w_poll = intersection_area / poll_area
      the share of a poll made up by this tract. A weighted average of a
      tract-level RATE (median income, a percentage) using w_poll expresses that
      rate on the poll. A poll's w_poll values sum to 1 across its tracts.

Downstream code picks the weight that matches the quantity (see
apply_crosswalk.py). The crosswalk itself is independent of any particular census
variable, so it's built once per boundary and reused for every dataset.

Usage:
    python scripts/build_census_crosswalk.py <target.geojson> <id_fields> <out.json>
      <id_fields>  comma-separated poll id properties, e.g. "AREA_LONG_CODE"
                   or "FED_NUM,PD_NUM" (joined with '-' into one poll id)
    # defaults build the municipal crosswalk:
    python scripts/build_census_crosswalk.py
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

import geopandas as gpd

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
TRACTS = DATA / "census-tracts.geojson"
TRACT_ID = "CTUID"

# Metric CRS (Statistics Canada Lambert) so intersection areas are in m².
METRIC = "EPSG:3347"

# Drop (tract, poll) pairs where the overlap is a negligible share of BOTH the
# tract and the poll — these are topological slivers from boundary misalignment,
# not real shared population.
MIN_WEIGHT = 0.001

DEFAULT_TARGET = DATA / "municipal-election-2026" / "subdivisions_with_wards.geojson"
DEFAULT_ID_FIELDS = "AREA_LONG_CODE"
DEFAULT_OUT = DATA / "crosswalks" / "tracts-to-municipal-polls.json"


def poll_id(row, fields: list[str]) -> str:
    return "-".join(str(row[f]) for f in fields)


def main() -> None:
    args = sys.argv[1:]
    target_path = Path(args[0]) if len(args) > 0 else DEFAULT_TARGET
    id_fields = (args[1] if len(args) > 1 else DEFAULT_ID_FIELDS).split(",")
    out_path = Path(args[2]) if len(args) > 2 else DEFAULT_OUT

    tracts = gpd.read_file(TRACTS).to_crs(METRIC)[[TRACT_ID, "geometry"]].copy()
    tracts["_tract_area"] = tracts.geometry.area

    target = gpd.read_file(target_path).to_crs(METRIC)
    missing = [f for f in id_fields if f not in target.columns]
    if missing:
        sys.exit(f"id field(s) {missing} not in {target_path.name}")
    target = target[id_fields + ["geometry"]].copy()
    target["_poll_id"] = target.apply(lambda r: poll_id(r, id_fields), axis=1)
    target["_poll_area"] = target.geometry.area
    print(f"{len(tracts)} tracts x {len(target)} polls from {target_path.name}")

    # Intersect every overlapping tract/poll pair (spatially indexed).
    pieces = gpd.overlay(
        tracts[[TRACT_ID, "_tract_area", "geometry"]],
        target[["_poll_id", "_poll_area", "geometry"]],
        how="intersection",
        keep_geom_type=True,
    )
    pieces["_inter"] = pieces.geometry.area
    pieces["w_tract"] = pieces["_inter"] / pieces["_tract_area"]
    pieces["w_poll"] = pieces["_inter"] / pieces["_poll_area"]
    before = len(pieces)
    pieces = pieces[(pieces["w_tract"] >= MIN_WEIGHT) | (pieces["w_poll"] >= MIN_WEIGHT)]
    print(f"{before} intersection pieces, {len(pieces)} kept after sliver filter")

    crosswalk: dict[str, list] = defaultdict(list)
    for _, r in pieces.iterrows():
        crosswalk[r["_poll_id"]].append(
            {
                "ctuid": r[TRACT_ID],
                "area_m2": round(float(r["_inter"]), 1),
                "w_tract": round(float(r["w_tract"]), 6),
                "w_poll": round(float(r["w_poll"]), 6),
            }
        )
    # Largest-overlap tract first, for readability and easy "dominant tract" use.
    for parts in crosswalk.values():
        parts.sort(key=lambda p: p["area_m2"], reverse=True)

    # Coverage report: polls with no tract overlap, and how completely each poll
    # is covered (w_poll should sum to ~1 for a poll fully inside the tract mesh).
    polls_covered = len(crosswalk)
    uncovered = sorted(set(target["_poll_id"]) - set(crosswalk))
    poll_cover = [sum(p["w_poll"] for p in parts) for parts in crosswalk.values()]
    thin = sum(1 for c in poll_cover if c < 0.9)
    print(
        f"{polls_covered}/{len(target)} polls mapped "
        f"({len(uncovered)} with no tract overlap, {thin} less than 90% covered)"
    )

    payload = {
        "tracts": TRACTS.name,
        "target": target_path.name,
        "id_fields": id_fields,
        "min_weight": MIN_WEIGHT,
        "crosswalk": crosswalk,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload))
    print(f"-> {out_path} ({out_path.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
