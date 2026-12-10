"""Express tract-level census data on a polling boundary via a crosswalk.

Takes a census CSV (keyed by census-tract GeoUID) and a crosswalk built by
build_census_crosswalk.py, and writes one value per poll — so census figures can
be shown on municipal or federal polling boundaries instead of tracts.

Two transfer modes, matching the two weights in the crosswalk:

  count (default)  poll = sum(tract_value * w_tract)
      For COUNTS (population, dwellings, people in a category). Apportions each
      tract's count to the polls that carve it up, by area share.

  rate (--rate)    poll = sum(tract_value * w_poll) / sum(w_poll)
      For RATES/intensities (median income, a percentage). Area-weighted average
      of the overlapping tracts. (An area-weighted mean, not population-weighted,
      because weights are geometric; fine where tract rates vary smoothly.)

Columns default to every numeric census column (Population, Dwellings, Households
and the dataset's value vector). Counts and rates shouldn't be mixed in one run:
use --rate for dollar/percentage datasets (e.g. income statistics).

Usage:
    python scripts/apply_crosswalk.py <census.csv> <crosswalk.json> [out.json] [--rate]
    python scripts/apply_crosswalk.py \
        public/data/income-statistics-...csv \
        public/data/crosswalks/tracts-to-municipal-polls.json --rate
"""

import json
import sys
from pathlib import Path

import pandas as pd

# Census CSV columns that are labels, not transferable values.
NON_VALUE = {"GeoUID", "Region Name"}


def numeric_columns(df: pd.DataFrame) -> list[str]:
    cols = []
    for c in df.columns:
        if c in NON_VALUE:
            continue
        if pd.to_numeric(df[c], errors="coerce").notna().any():
            cols.append(c)
    return cols


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    if len(args) < 2:
        print(__doc__)
        sys.exit(1)
    csv_path, cw_path = Path(args[0]), Path(args[1])
    rate = "--rate" in flags

    df = pd.read_csv(csv_path, dtype=str)
    if "GeoUID" not in df.columns:
        sys.exit("census CSV must have a GeoUID column")
    cols = numeric_columns(df)
    # GeoUID in the CSV ("5350001.00") must match the crosswalk ctuid format.
    values = {
        str(r["GeoUID"]): {c: pd.to_numeric(r[c], errors="coerce") for c in cols}
        for _, r in df.iterrows()
    }

    cw = json.loads(cw_path.read_text())
    crosswalk = cw["crosswalk"]
    weight_key = "w_poll" if rate else "w_tract"
    print(
        f"{csv_path.name}: {len(cols)} column(s) onto {len(crosswalk)} polls "
        f"from {cw_path.name} [{'rate/avg' if rate else 'count/apportion'}]"
    )

    out: dict[str, dict] = {}
    for pid, parts in crosswalk.items():
        acc = {c: 0.0 for c in cols}
        wsum = 0.0
        used = False
        for part in parts:
            tract = values.get(part["ctuid"])
            if tract is None:
                continue
            w = part[weight_key]
            wsum += w
            for c in cols:
                v = tract[c]
                if pd.notna(v):
                    acc[c] += v * w
                    used = True
        if not used:
            continue
        if rate:
            row = {c: round(acc[c] / wsum, 2) if wsum else None for c in cols}
        else:
            row = {c: round(acc[c], 2) for c in cols}
        out[pid] = row

    out_path = (
        Path(args[2])
        if len(args) > 2
        else cw_path.parent / f"{csv_path.stem[:48]}--{cw_path.stem}.json"
    )
    payload = {
        "source_csv": csv_path.name,
        "crosswalk": cw_path.name,
        "mode": "rate" if rate else "count",
        "columns": cols,
        "values": out,
    }
    out_path.write_text(json.dumps(payload))
    print(f"-> {out_path} ({len(out)} polls, {out_path.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
