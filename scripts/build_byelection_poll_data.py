"""Build the by-election poll overlay consumed by the frontend.

The frontend poll choropleth joins geometry to results on a synthetic
``AREA_LONG_CODE`` property (the same convention the municipal election uses).
Elections Canada's by-election package ships geometry (polling divisions) and a
poll-by-poll CSV that do NOT share a join key, so this script bridges them:

  * geometry:  ``polling-divisions.geojson`` — one Polygon per polling division,
    properties include ``FED_NUM`` (federal electoral district) and ``PD_NUM``
    (polling division number).
  * results:   ``pollbypoll_bureauparbureau35007.csv`` — one row per polling
    division with one column per candidate plus ``Total Votes`` / ``Rejected
    Ballots``.  UTF-8 with BOM.

For district 35007 (Beaches–East York) we keep every polling division that has a
standalone result and attach a ``poll`` property of the shape the frontend
expects — ``{ward, poll, total, votes}`` — plus a synthetic
``AREA_LONG_CODE = f"{ward}{pd:03d}"`` so the existing poll renderer can join
without changes.

Divisions whose row reads "Combined with No. X" carried their ballots into
another division and have no standalone result, so they are left without a
``poll`` property (rendered as boundary-only, like the municipal dataset does for
unmapped divisions).
"""
import csv
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "public" / "data" / "byelection-2026"

GEOMETRY = DATA / "polling-divisions.geojson"
RESULTS_CSV = DATA / "pollbypoll_bureauparbureau35007.csv"
OUT_GEOJSON = DATA / "poll_subdivisions.geojson"
OUT_INDEX = DATA / "poll_index.json"

WARD = 35007  # federal electoral district "Beaches–East York"
WARD_LABEL = "Beaches–East York"

CANDIDATES = [
    "Shannon Devine",
    "Michel Lachance",
    "Bruce Livesey",
    "Tanveer Shahnawaz",
    "Jim Syrbos",
    "Cameron Thomas",
]

PD_COL = "Polling Division Number/Numéro de section de vote"


def num(v: str) -> int:
    """Parse a numeric cell, returning 0 for blanks/notes like 'Combined…'."""
    v = (v or "").strip()
    return int(v) if v.isdigit() else 0


def main() -> None:
    # 1. Results, keyed by polling-division number.
    by_pd: dict[int, dict] = {}
    with open(RESULTS_CSV, encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            pd = num(row[PD_COL])
            if pd == 0:
                continue  # "Group 1/2" aggregate rows + "Combined with No. X"
            votes = {name: num(row[name]) for name in CANDIDATES}
            total = sum(votes.values())  # excludes rejected ballots, matching
            if total == 0:
                continue  # division closed / had no recorded votes
            by_pd[pd] = {"votes": votes, "total": total}

    # 2. Geometry, filtered to this district, each division joined to its result.
    geometry = json.loads(GEOMETRY.read_text(encoding="utf-8"))
    features = [
        f
        for f in geometry["features"]
        if int(f["properties"].get("FED_NUM", 0)) == WARD
    ]

    joined = 0
    skipped = 0
    for f in features:
        pd = int(f["properties"]["PD_NUM"])
        props = f.setdefault("properties", {})
        result = by_pd.get(pd)
        if result is None:
            skipped += 1
            props.pop("poll", None)
            continue
        props["poll"] = {
            "ward": WARD,
            "poll": pd,
            "total": result["total"],
            "votes": result["votes"],
        }
        props["AREA_LONG_CODE"] = f"{WARD}{pd:03d}"
        joined += 1

    out = {
        "type": "FeatureCollection",
        "crs": geometry.get("crs"),
        "features": features,
    }
    OUT_GEOJSON.write_text(
        json.dumps(out, ensure_ascii=False), encoding="utf-8"
    )

    # 3. Candidate index, ordered by total votes (winner first).
    totals: dict[str, int] = {name: 0 for name in CANDIDATES}
    for result in by_pd.values():
        for name, votes in result["votes"].items():
            totals[name] += votes
    candidates = [
        name for name, _ in sorted(totals.items(), key=lambda kv: -kv[1])
    ]

    index = {
        "election": "by-election-2026",
        "district": WARD,
        "wards": [WARD],
        "wardCandidates": {str(WARD): candidates},
        "wardLabels": {str(WARD): WARD_LABEL},
    }
    OUT_INDEX.write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"district {WARD}: joined {joined} divisions, "
        f"skipped {skipped} (no standalone result)"
    )
    print("candidates by total votes:")
    for name in candidates:
        print(f"  {name:18} {totals[name]:>6}")
    print(f"wrote {OUT_GEOJSON.name} and {OUT_INDEX.name}")


if __name__ == "__main__":
    main()
