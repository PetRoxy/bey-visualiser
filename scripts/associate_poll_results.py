"""Join per-poll councillor vote counts onto the sub-division geometry.

Poll_By_Poll_Councillor.xlsx holds one sheet per city ward ("Ward 1".."Ward
25"). Each sheet lists the candidates that ran in that ward as rows, and the
ward's polls (voting sub-divisions) as columns; each cell is that candidate's
vote count in that poll, with a "City Ward N Totals" row giving the poll
totals. The xlsx poll numbers map straight onto the sub-division codes in
public/data/municipal-election-2026/subdivisions_with_wards.geojson: a poll number P in ward W is the
sub-division whose AREA_LONG_CODE is f"{W:02d}{P:03d}" (the 3-digit short code).

For every sub-division feature this writes a `poll` property:

    "poll": {
        "ward": 6,
        "poll": 5,
        "total": 1316,                 # votes cast in this poll
        "votes": {"Artamonov Alexander": 29, ...}   # per-candidate counts
    }

so the frontend can colour a chosen sub-division by any candidate's share of
that poll's total. A per-ward index of candidates that ran in each ward is
written to public/data/municipal-election-2026/poll_index.json to populate the
ward/candidate pickers.

Usage:
    .venv/bin/python scripts/associate_poll_results.py
"""

import json
import re
from collections import OrderedDict
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
MUNI = ROOT / "public" / "data" / "municipal-election-2026"
XLSX = MUNI / "Poll_By_Poll_Councillor.xlsx"
GEOJSON_IN = MUNI / "subdivisions_with_wards.geojson"
GEOJSON_OUT = MUNI / "poll_subdivisions.geojson"
INDEX_OUT = MUNI / "poll_index.json"


def parse_ward_sheet(ws, ward_num: int) -> tuple[dict, dict]:
    """Return (per-poll candidate votes, per-poll totals) for one ward sheet.

    Layout (1-based rows): 1 = ward title, 2 = "Subdivision" + poll columns +
    "Total", 3 = "Councillor", 4.. = candidate rows, last = "City Ward N
    Totals". The poll columns are the numeric headers in row 2; the final
    "Total" column (each candidate's ward total) is not a poll and is skipped.
    """
    rows = list(ws.iter_rows(values_only=True))
    subrow = rows[1]

    # Poll columns: numeric headers in row 2, excluding the trailing "Total".
    poll_cols = []
    for col_index in range(1, len(subrow)):
        value = subrow[col_index]
        if isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            poll_cols.append((col_index, int(value)))

    votes: dict[int, dict[str, int]] = {}
    totals: dict[int, int] = {}

    for row in rows[3:]:
        name = row[0]
        if not isinstance(name, str):
            continue
        name = name.strip()
        if not name or name.lower().endswith("totals"):
            continue
        per_poll = {}
        for col_index, poll in poll_cols:
            count = row[col_index]
            per_poll[poll] = 0 if count is None else int(count)
        votes_by_poll = {p: per_poll.get(p, 0) for _, p in poll_cols}
        for poll, per_candidate in votes_by_poll.items():
            votes.setdefault(poll, {})[name] = per_candidate

    # Poll totals come from the "City Ward N Totals" row.
    for row in rows:
        if isinstance(row[0], str) and row[0].strip().lower().endswith("totals"):
            for col_index, poll in poll_cols:
                total = row[col_index]
                totals[poll] = 0 if total is None else int(total)
            break

    return votes, totals


def main() -> None:
    wb = openpyxl.load_workbook(XLSX, read_only=True, data_only=True)

    # ward_num -> (poll -> candidate -> votes, poll -> total)
    ward_data: dict[int, tuple[dict, dict]] = {}
    ward_candidates: dict[int, OrderedDict[str, None]] = {}
    for sheet_name in wb.sheetnames:
        m = re.search(r"(\d+)$", sheet_name.strip())
        if not m:
            continue
        ward_num = int(m.group(1))
        votes, totals = parse_ward_sheet(wb[sheet_name], ward_num)
        ward_data[ward_num] = (votes, totals)
        per_ward = ward_candidates.setdefault(ward_num, OrderedDict())
        for per_poll in votes.values():
            for name in per_poll:
                per_ward[name] = None
        print(f"{sheet_name}: {len(votes)} polls, {len(per_ward)} candidates so far")

    geojson = json.loads(GEOJSON_IN.read_text())
    matched = unmatched = 0
    for feature in geojson["features"]:
        props = feature["properties"]
        long_code = str(props.get("AREA_LONG_CODE", ""))
        if len(long_code) < 5:
            unmatched += 1
            continue
        ward_num = int(long_code[:2])
        poll = int(long_code[2:])
        entry = ward_data.get(ward_num)
        if entry is None:
            unmatched += 1
            continue
        votes_by_poll, totals = entry
        poll_votes = votes_by_poll.get(poll)
        if poll_votes is None:
            unmatched += 1
            continue
        props["poll"] = {
            "ward": ward_num,
            "poll": poll,
            "total": totals.get(poll, 0),
            "votes": poll_votes,
        }
        matched += 1

    GEOJSON_OUT.write_text(json.dumps(geojson))
    index = {
        "wards": sorted(ward_candidates),
        "wardCandidates": {
            w: sorted(names) for w, names in ward_candidates.items()
        },
    }
    INDEX_OUT.write_text(json.dumps(index, indent=2))
    print(
        f"\nWrote {matched}/{matched + unmatched} sub-divisions to "
        f"{GEOJSON_OUT.relative_to(ROOT)} and {len(ward_candidates)} wards to "
        f"{INDEX_OUT.relative_to(ROOT)}"
    )
    if unmatched:
        print(f"  ({unmatched} sub-divisions had no matching ward/poll)")


if __name__ == "__main__":
    main()
