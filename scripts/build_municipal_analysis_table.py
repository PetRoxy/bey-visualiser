"""Prebake a per-polling-subdivision analysis table for the Toronto council race.

The municipal counterpart to build_poll_analysis_table.py. Same idea — vote shares
joined to census dimensions, one row per poll, so the frontend regresses live — but
the council election is 25 INDEPENDENT contests: each ward elects its own
councillor from its own candidate list, so the table is grouped by ward and a
regression runs within one ward (a candidate's share across that ward's
subdivisions vs a dimension). See the FRONTEND HANDOFF note in public/data/README.md.

Results come from Poll_By_Poll_Councillor.xlsx: one sheet per ward, TRANSPOSED
relative to Elections Canada files — subdivisions are columns, candidates are rows:

    City Ward 1 Etobicoke North
    Subdivision   1    3    5   ...  Total
    Councillor
    Abbey Abraham 4    5   29   ...  389
    ...
    City Ward 1 Totals ...

The poll id is AREA_LONG_CODE = 2-digit ward + 3-digit subdivision (sheet "Ward 1",
subdivision 3 -> "01003"), which is the municipal crosswalk's key. Subdivision
numbers >= 90 are advance/mail/special polls with no geometry; they count toward a
ward's totals but are not emitted as analysis rows.

Usage:
    python scripts/build_municipal_analysis_table.py [councillor.xlsx] [crosswalk.json] [out.json]
    # defaults build the standard table:
    python scripts/build_municipal_analysis_table.py
"""

import json
import re
import sys
from pathlib import Path

import pandas as pd

from census_poll_dimensions import (
    DATA,
    PENDING_DIMENSIONS,
    dimensions_manifest,
    load_dimension_sources,
    poll_census,
)

DEFAULT_XLSX = DATA / "municipal-election-2026" / "Poll_By_Poll_Councillor.xlsx"
DEFAULT_CROSSWALK = DATA / "crosswalks" / "tracts-to-municipal-polls.json"
DEFAULT_OUT = DATA / "municipal-election-2026" / "poll-analysis-municipal.json"

# Subdivision numbers at/above this are non-geographic (advance, mail-in, etc.).
SPECIAL_POLL_MIN = 90


def ward_name(title: str) -> str:
    """'City Ward 1 Etobicoke North' -> 'Etobicoke North'."""
    return re.sub(r"^City Ward\s*\d+\s*", "", str(title)).strip()


def parse_ward_sheet(df: pd.DataFrame):
    """From one ward sheet (read with header=None) return the ward name, the
    candidate order, per-subdivision {candidate: votes} for geographic polls, and
    each candidate's ward-wide Total.

    Per-subdivision votes drive the share regression; the share denominator is
    valid candidate votes in that subdivision. The ward winner is taken from the
    sheet's Total column (all polls, incl. advance/mail) — re-summing only the
    geographic polls can flip a close race, so it is NOT used for the winner."""
    name = ward_name(df.iloc[0, 0])

    # Locate the 'Subdivision' header row; its cells are subdivision numbers, one
    # per column, with a final 'Total' column holding each candidate's ward total.
    hdr = next(i for i in range(len(df)) if str(df.iloc[i, 0]).strip().lower() == "subdivision")
    col_subdiv: dict[int, int] = {}
    total_col = None
    for c in range(1, df.shape[1]):
        cell = str(df.iloc[hdr, c]).strip()
        if cell.lower() == "total":
            total_col = c
        elif cell not in ("", "nan"):
            col_subdiv[c] = int(float(cell))

    # Candidate rows sit below the 'Councillor' label row; skip blank rows and the
    # ward Totals line.
    candidates: list[str] = []
    ward_totals: dict[str, int] = {}
    votes_by_sub: dict[int, dict[str, int]] = {s: {} for s in col_subdiv.values()}
    for i in range(hdr + 1, len(df)):
        label = str(df.iloc[i, 0]).strip()
        if label in ("", "nan") or label.lower() == "councillor" or "total" in label.lower():
            continue
        candidates.append(label)
        tot = pd.to_numeric(df.iloc[i, total_col], errors="coerce") if total_col else None
        ward_totals[label] = int(tot) if pd.notna(tot) else 0
        for c, sub in col_subdiv.items():
            v = pd.to_numeric(df.iloc[i, c], errors="coerce")
            votes_by_sub[sub][label] = int(v) if pd.notna(v) else 0

    geographic = [
        (sub, votes_by_sub[sub]) for sub in col_subdiv.values() if sub < SPECIAL_POLL_MIN
    ]
    return name, candidates, geographic, ward_totals


def main() -> None:
    args = sys.argv[1:]
    xlsx_path = Path(args[0]) if len(args) > 0 else DEFAULT_XLSX
    crosswalk_path = Path(args[1]) if len(args) > 1 else DEFAULT_CROSSWALK
    out_path = Path(args[2]) if len(args) > 2 else DEFAULT_OUT

    cw = json.loads(crosswalk_path.read_text())
    crosswalk = cw["crosswalk"]
    denoms, numerators = load_dimension_sources()

    xl = pd.ExcelFile(xlsx_path)
    wards = []
    total_polls = 0
    missing_cover = 0
    for sheet in xl.sheet_names:
        ward_num = int(re.search(r"\d+", sheet).group())
        df = pd.read_excel(xl, sheet, header=None, dtype=str)
        name, candidates, geographic, ward_totals = parse_ward_sheet(df)

        polls = []
        for sub, votes in geographic:
            code = f"{ward_num:02d}{sub:03d}"
            parts = crosswalk.get(code)
            if not parts:  # geographic poll with no tract overlap (rare)
                missing_cover += 1
                continue
            total = sum(votes.values())
            winner = max(votes, key=votes.get) if total else None
            polls.append(
                {
                    "subdivision": sub,
                    "area_code": code,
                    "total_votes": total,
                    "winner": winner,
                    "shares": {
                        c: round(votes.get(c, 0) / total, 4) if total else None
                        for c in candidates
                    },
                    **poll_census(parts, denoms, numerators),
                }
            )
        polls.sort(key=lambda p: p["subdivision"])
        total_polls += len(polls)
        wards.append(
            {
                "ward": ward_num,
                "name": name,
                "candidates": candidates,
                "winner": max(ward_totals, key=ward_totals.get) if ward_totals else None,
                "n_polls": len(polls),
                "polls": polls,
            }
        )
        print(f"  Ward {ward_num:2d} {name:24s} {len(candidates)} cands, {len(polls)} polls")

    payload = {
        "election": "Toronto City Council (poll by poll)",
        "n_wards": len(wards),
        "n_polls": total_polls,
        "source": {
            "results": xlsx_path.name,
            "crosswalk": crosswalk_path.name,
            "tracts": cw.get("tracts"),
        },
        "dimensions": dimensions_manifest(),
        "pending_dimensions": PENDING_DIMENSIONS,
        "wards": wards,
    }
    out_path.write_text(json.dumps(payload))
    size_kb = out_path.stat().st_size // 1024
    note = f" ({missing_cover} geographic polls had no tract overlap)" if missing_cover else ""
    print(
        f"-> {out_path} ({len(wards)} wards, {total_polls} polls, "
        f"{len(payload['dimensions'])} dimensions, {size_kb} KB){note}"
    )


if __name__ == "__main__":
    main()
