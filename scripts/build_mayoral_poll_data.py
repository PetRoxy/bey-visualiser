"""Build the mayoral-election-2026 poll dataset.

Parses the transposed per-ward Excel sheets (Poll_By_Poll_Mayor.xlsx), joins the
mayoral vote counts to the municipal poll-subdivision geometry on
AREA_LONG_CODE, and emits:

  - public/data/mayoral-election-2026/poll_subdivisions.geojson
  - public/data/mayoral-election-2026/poll_index.json
  - public/data/mayoral-election-2026/poll-analysis-mayoral.json

The single city-wide mayoral race is represented by a fake ward `0` so the
ward-picker auto-selects it (PollIndex.wards == [0]). Sub-division numbers >= 97
are advance/mail/special polls with no geometry and are excluded.
"""

from __future__ import annotations

import json
import pathlib
from collections import defaultdict

import pandas as pd

from census_poll_dimensions import (
    DIMENSIONS,
    PENDING_DIMENSIONS,
    dimensions_manifest,
    load_dimension_sources,
    poll_census,
)

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
MAYORAL_DIR = DATA / "mayoral-election-2026"
XLSX = MAYORAL_DIR / "Poll_By_Poll_Mayor.xlsx"
MUNICIPAL_GEOJSON = DATA / "municipal-election-2026" / "poll_subdivisions.geojson"
CROSSWALK = DATA / "crosswalks" / "tracts-to-municipal-polls.json"

FAKE_WARD = 0  # city-wide mayoral race
SUB_MAX = 97  # sub-division numbers >= 97 have no geometry; skip them


def parse_ward_xlsx() -> tuple[list[str], dict[str, dict[str, int]]]:
    """Return (candidates, {AREA_LONG_CODE: {candidate: votes}}).

    Each sheet is transposed: row 0 = ward name, row "Subdivision" = sub
    numbers, a "Mayor" label row, then one row per candidate with per-sub votes.
    """
    xl = pd.ExcelFile(XLSX)
    candidates: list[str] | None = None
    by_code: dict[str, dict[str, int]] = defaultdict(dict)

    for sheet in xl.sheet_names:
        ward = int(sheet.split()[-1])  # "Ward N"
        df = pd.read_excel(xl, sheet, header=None, dtype=str)

        hdr = next(
            i
            for i in range(len(df))
            if str(df.iloc[i, 0]).strip().lower() == "subdivision"
        )
        cols = [str(df.iloc[hdr, c]).strip() for c in range(df.shape[1])]
        sub_cols = [
            c
            for c in range(1, df.shape[1])
            if cols[c].lower() not in ("", "nan", "total")
        ]

        # Candidate rows run until the ward totals row.
        for i in range(hdr + 1, len(df)):
            label = str(df.iloc[i, 0]).strip()
            if label in ("", "nan") or label.lower() == "mayor":
                continue
            if "total" in label.lower():
                break
            cand = label
            if candidates is None:
                candidates = [cand]
                for j in range(i + 1, len(df)):
                    nxt = str(df.iloc[j, 0]).strip()
                    if nxt in ("", "nan") or nxt.lower() == "mayor":
                        continue
                    if "total" in nxt.lower():
                        break
                    candidates.append(nxt)

            for c in sub_cols:
                sub = int(float(cols[c]))
                if sub >= SUB_MAX:
                    continue
                cell = df.iloc[i, c]
                if str(cell).strip() in ("", "nan"):
                    continue
                votes = int(float(cell))
                if votes <= 0:
                    continue
                code = f"{ward:02d}{sub:03d}"
                by_code[code][cand] = by_code[code].get(cand, 0) + votes

    assert candidates is not None
    return candidates, by_code


def load_municipal_geojson():
    return json.loads(MUNICIPAL_GEOJSON.read_text())


def load_crosswalk() -> dict:
    return json.loads(CROSSWALK.read_text())["crosswalk"]


def main() -> None:
    candidates, by_code = parse_ward_xlsx()
    geojson = load_municipal_geojson()
    crosswalk = load_crosswalk()

    # --- 1. Join votes to municipal geometry; re-ward as city-wide (0). ---
    geo_by_code = {
        str(f["properties"]["AREA_LONG_CODE"]): f for f in geojson["features"]
    }
    used_codes: set[str] = set()
    n_features = 0
    for f in geojson["features"]:
        code = str(f["properties"]["AREA_LONG_CODE"])
        votes = by_code.get(code)
        if not votes:
            continue
        f["properties"]["poll"] = {
            "ward": FAKE_WARD,
            "poll": f["properties"]["poll"]["poll"],
            "total": sum(votes.values()),
            "votes": votes,
        }
        used_codes.add(code)
        n_features += 1

    out_geo = {"type": "FeatureCollection", "features": geojson["features"]}
    MAYORAL_DIR.mkdir(parents=True, exist_ok=True)
    (MAYORAL_DIR / "poll_subdivisions.geojson").write_text(
        json.dumps(out_geo, ensure_ascii=False, indent=2)
    )

    # --- 2. poll_index.json (single fake ward -> auto-selects). ---
    index = {
        "wards": [FAKE_WARD],
        "wardCandidates": {str(FAKE_WARD): candidates},
        "wardLabels": {str(FAKE_WARD): "City-wide (Mayor)"},
    }
    (MAYORAL_DIR / "poll_index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2)
    )

    # --- 3. Flat analysis table (by-election style) with census dims. ---
    denoms, numerators = load_dimension_sources()
    polls = []
    for code in sorted(by_code):
        if code not in crosswalk:
            continue
        votes = by_code[code]
        total = sum(votes.values())
        if total <= 0:
            continue
        shares = {c: round(v / total, 6) for c, v in votes.items()}
        winner = max(votes, key=votes.get)

        census = poll_census(crosswalk[code], denoms, numerators)
        polls.append(
            {
                "pd": code,
                "total_votes": total,
                "winner": winner,
                "shares": shares,
                "population": census["population"],
                "households": census["households"],
                "dims": census["dims"],
            }
        )

    analysis = {
        "district": FAKE_WARD,
        "n_polls": len(polls),
        "source": "Poll_By_Poll_Mayor.xlsx",
        "candidates": candidates,
        "dimensions": dimensions_manifest(),
        "pending_dimensions": list(PENDING_DIMENSIONS),
        "polls": polls,
    }
    (MAYORAL_DIR / "poll-analysis-mayoral.json").write_text(
        json.dumps(analysis, ensure_ascii=False, indent=2)
    )

    print(f"candidates: {len(candidates)}")
    print(f"features joined: {n_features} of {len(geo_by_code)}")
    print(f"analysis polls: {len(polls)}")


if __name__ == "__main__":
    main()
