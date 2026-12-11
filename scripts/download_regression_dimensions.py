"""Fetch the census columns that carry real regression signal.

The universe-total CSVs already in public/data (e.g. the LICO/mother-tongue/
employment-income "total" files) are near-constant across tracts — they count the
population the theme applies to, not the breakdown — so a regression on them is
meaningless. This fetches the actual breakdown vectors instead and writes one CSV
per dimension in the same shape as the other census files (context columns + a
single value column, last), so census_poll_dimensions.py can pick them up.

Each produced value is a per-tract INTENSIVE quantity (a share or a dollar level),
which the dimension registry apportions onto polls as a population-weighted mean
(the "mean" agg), not a count ratio:

  low-income-rate-lico-at              v_CA21_1085 / 100          share (0..1)
  median-employment-income             v_CA21_578                dollars
  french-mother-tongue-share           v_CA21_1186 / v_CA21_1174 share (0..1)
  non-official-mother-tongue-share     v_CA21_1189 / v_CA21_1174 share (0..1)

Usage:
    .venv/bin/python scripts/download_regression_dimensions.py
"""

from pathlib import Path

import pandas as pd
import pycancensus as pc

TORONTO_CSD = "3520005"
DATASET = "CA21"
DATA_DIR = Path(__file__).resolve().parent.parent / "public" / "data"
CONTEXT_COLS = ["GeoUID", "Region Name", "Population", "Dwellings", "Households"]

API_KEY = "CensusMapper_fcc733de46be9855cdf361f2411e77f8"

# All vectors we need to pull (numerators, denominators, published rates).
VECTORS = [
    "v_CA21_1085",  # Prevalence of low income (LICO-AT) (%)
    "v_CA21_578",  # Median employment income among recipients ($)
    "v_CA21_1174",  # Mother tongue — total (denominator)
    "v_CA21_1186",  # Mother tongue — French (single response)
    "v_CA21_1189",  # Mother tongue — non-official languages
]


def col_for(df: pd.DataFrame, vector: str) -> str:
    """The returned column for a vector id (get_census names it 'v_CA21_x: label')."""
    hits = [c for c in df.columns if c.startswith(vector + ":") or c == vector]
    if not hits:
        raise SystemExit(f"vector {vector} not in fetched columns")
    return hits[0]


def write_csv(df: pd.DataFrame, values: pd.Series, label: str, stem: str) -> None:
    """Write context columns + one value column (named `label`, last) to stem.csv."""
    context = [c for c in CONTEXT_COLS if c in df.columns]
    out = df[context].copy()
    out[label] = values
    path = DATA_DIR / f"{stem}.csv"
    out.to_csv(path, index=False)
    present = values.notna().sum()
    print(f"  {stem}.csv  ({present}/{len(out)} tracts with a value)")


def main() -> None:
    pc.set_api_key(API_KEY, install=True)
    df = pc.get_census(
        dataset=DATASET,
        regions={"CSD": [TORONTO_CSD]},
        vectors=VECTORS,
        level="CT",
        quiet=True,
    )
    print(f"Fetched {len(df)} census tracts")

    num = lambda vec: pd.to_numeric(df[col_for(df, vec)], errors="coerce")
    low_income = num("v_CA21_1085")
    median_income = num("v_CA21_578")
    mt_total = num("v_CA21_1174")
    french = num("v_CA21_1186")
    non_official = num("v_CA21_1189")

    # Low-income prevalence is published as a percentage; store it as a 0..1 share
    # so it matches the other share dimensions (renter_pct etc.).
    write_csv(
        df, low_income / 100.0,
        "Low-income rate (LICO-AT, share of applicable population)",
        "low-income-rate-lico-at",
    )
    write_csv(
        df, median_income,
        "Median employment income in 2020 among recipients ($)",
        "median-employment-income",
    )
    write_csv(
        df, (french / mt_total).where(mt_total > 0),
        "French mother tongue (share of population)",
        "french-mother-tongue-share",
    )
    write_csv(
        df, (non_official / mt_total).where(mt_total > 0),
        "Non-official mother tongue (share of population)",
        "non-official-mother-tongue-share",
    )


if __name__ == "__main__":
    main()
