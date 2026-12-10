"""Join Elections Canada poll-by-poll results onto polling-division geometry.

Reads an Elections Canada "poll by poll / bureau par bureau" results CSV and the
polling-division GeoJSON produced by convert_pd_shapefile.py, and writes an
enriched GeoJSON where each polling division carries its vote results. The map
can then colour divisions by any candidate's share, the winner, or turnout.

The CSV layout is fixed by Elections Canada: the first four columns are the
electoral-district number, district name, polling-division number and name; the
last three are rejected ballots, total votes and electors. Everything between is
one column per candidate. This script keys off that layout, so it works for any
district's file, not just the one in this repo.

Divisions in the GeoJSON with no matching CSV row (and CSV rows with no geometry,
e.g. advance polls) are reported but not dropped — unmatched divisions simply get
a null `results` so the frontend can grey them out.

Join key: (FED_NUM / electoral-district number, PD_NUM / polling-division number).

Usage:
    python scripts/map_election_results.py <results.csv> \
        [polling-divisions.geojson] [out.geojson]
"""

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import pandas as pd

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
DEFAULT_GEOJSON = DATA / "byelection-2026" / "polling-divisions.geojson"

# Substrings identifying the three bookkeeping columns that trail the candidates.
# Matched case-insensitively against the (bilingual) headers.
TAIL_MARKERS = ["rejected ballots", "total votes", "electors"]


def english(label: str) -> str:
    """Elections Canada headers/values are bilingual as 'English/French'; keep
    the English half (and collapse the common doubled 'Name/Name' case)."""
    return str(label).split("/", 1)[0].strip()


def detect_columns(cols: list[str]) -> tuple[list[str], dict[str, str]]:
    """Return (candidate_columns, tail_column_lookup) from the header row.

    The first four columns are structural (district #, district name, PD #, PD
    name); the trailing rejected/total/electors columns are found by marker so a
    district with a different candidate count still parses. Candidates are
    whatever sits between."""
    lower = [c.lower() for c in cols]
    tail = {}
    for marker in TAIL_MARKERS:
        for i, name in enumerate(lower):
            if marker in name:
                tail[marker] = cols[i]
                break
    first_tail = min((cols.index(c) for c in tail.values()), default=len(cols))
    candidates = cols[4:first_tail]
    return candidates, tail


def to_int(value) -> int:
    if pd.isna(value):
        return 0
    s = str(value).strip().replace(",", "")
    return int(float(s)) if s else 0


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    csv_path = Path(sys.argv[1])
    geojson_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_GEOJSON

    df = pd.read_csv(csv_path, encoding="utf-8-sig", dtype=str)
    cols = list(df.columns)
    district_col, pd_col = cols[0], cols[2]
    candidates, tail = detect_columns(cols)
    print(f"Candidates ({len(candidates)}): {', '.join(candidates)}")

    # Build result rows keyed by (district number, polling-division number). Rows
    # whose PD number is blank or non-numeric (advance-poll group subtotals) have
    # no geometry to join to, so they're skipped here.
    results: dict[tuple[int, int], dict] = {}
    skipped = 0
    merged = 0
    for _, row in df.iterrows():
        pd_raw = str(row[pd_col]).strip()
        if not pd_raw.isdigit():
            skipped += 1
            continue
        district = int(float(row[district_col]))
        pd_num = int(pd_raw)

        # Some divisions report no votes of their own because they're merged into
        # a neighbouring one ("Combined with No. 116"). They have geometry but no
        # counts, so record the link and leave votes null.
        first_cell = str(row[candidates[0]])
        if "combined with" in first_cell.lower():
            # The target division number appears only in the French half
            # ("...n°116"), so scan the whole (bilingual) cell, not english().
            nums = re.findall(r"\d+", first_cell)
            results[(district, pd_num)] = {
                "votes": None,
                "merged_into": int(nums[-1]) if nums else None,
                "electors": to_int(row[tail["electors"]]) if "electors" in tail else 0,
                "winner": None,
            }
            merged += 1
            continue

        votes = {c: to_int(row[c]) for c in candidates}
        total = to_int(row[tail["total votes"]]) if "total votes" in tail else sum(votes.values())
        electors = to_int(row[tail["electors"]]) if "electors" in tail else 0
        rejected = to_int(row[tail["rejected ballots"]]) if "rejected ballots" in tail else 0
        winner = max(votes, key=votes.get) if total else None
        results[(district, pd_num)] = {
            "votes": votes,
            "total_votes": total,
            "rejected_ballots": rejected,
            "electors": electors,
            "winner": winner,
            "winner_votes": votes[winner] if winner else 0,
            "winner_share": round(votes[winner] / total, 4) if winner and total else None,
            "turnout": round(total / electors, 4) if electors else None,
        }
    print(
        f"Parsed {len(results)} polling divisions "
        f"({merged} merged into a neighbour, {skipped} non-geographic rows skipped)"
    )

    geo = json.loads(geojson_path.read_text())
    matched = 0
    used_keys = set()
    per_district_feat = defaultdict(int)
    for feature in geo["features"]:
        props = feature["properties"]
        key = (int(props["FED_NUM"]), int(props["PD_NUM"]))
        per_district_feat[key[0]] += 1
        result = results.get(key)
        props["results"] = result
        if result is not None:
            matched += 1
            used_keys.add(key)

    # Report coverage: divisions with no results, and results with no geometry.
    districts_in_csv = {k[0] for k in results}
    geojson_in_scope = sum(per_district_feat[d] for d in districts_in_csv)
    unmatched_results = sorted(set(results) - used_keys)
    print(
        f"Matched {matched} features to results "
        f"({geojson_in_scope} features in the {len(districts_in_csv)} district(s) with data)"
    )
    if unmatched_results:
        print(
            f"  {len(unmatched_results)} result rows had no geometry "
            f"(e.g. merged/mobile polls): {[k[1] for k in unmatched_results]}"
        )

    # Carry candidate order + provenance on the collection so the frontend knows
    # the candidate set without re-reading the CSV. (Readers ignore unknown keys.)
    geo["candidates"] = candidates
    geo["districts"] = sorted(districts_in_csv)
    geo["source"] = csv_path.name

    if len(sys.argv) > 3:
        out_path = Path(sys.argv[3])
    else:
        tag = "-".join(str(d) for d in sorted(districts_in_csv))
        out_path = geojson_path.parent / f"results-{tag}.geojson"
    out_path.write_text(json.dumps(geo))
    print(f"-> {out_path} ({out_path.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
