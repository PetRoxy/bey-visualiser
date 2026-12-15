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
  dwelling-apartment-share             (438+439+440) / 434       share (0..1)
  dwelling-highrise-share              440 / 434                 share (0..1)
  dwelling-lowrise-share               (438+439) / 434           share (0..1)
  dwelling-detached-share              435 / 434                 share (0..1)

Usage:
    .venv/bin/python scripts/download_regression_dimensions.py [stem ...]

With no arguments every dimension below is written. Pass one or more output stems
to fetch only the census vectors those dimensions need (e.g. `dwelling-highrise-
share dwelling-lowrise-share`) so the API isn't hit for data we aren't writing.
Valid stems:
    low-income-rate-lico-at median-employment-income
    french-mother-tongue-share non-official-mother-tongue-share
    dwelling-apartment-share dwelling-highrise-share
    dwelling-lowrise-share dwelling-detached-share
"""

import sys
from pathlib import Path

import pandas as pd
import pycancensus as pc

TORONTO_CSD = "3520005"
DATASET = "CA21"
DATA_DIR = Path(__file__).resolve().parent.parent / "public" / "data"
CONTEXT_COLS = ["GeoUID", "Region Name", "Population", "Dwellings", "Households"]

API_KEY = "CensusMapper_fcc733de46be9855cdf361f2411e77f8"

# Each dimension is self-describing: its output CSV `stem`, the value-column
# `label`, the census `vectors` it needs, and a `compute` that turns the fetched
# frame into the per-tract value series. The script fetches only the union of
# vectors required by the dimensions requested on the CLI, so it never hits the
# API for data it won't write. `num` is a column lookup, not a fetch.


def col_for(df: pd.DataFrame, vector: str) -> str:
    """The returned column for a vector id (get_census names it 'v_CA21_x: label')."""
    hits = [c for c in df.columns if c.startswith(vector + ":") or c == vector]
    if not hits:
        raise SystemExit(f"vector {vector} not in fetched columns")
    return hits[0]


def num(df: pd.DataFrame, vector: str) -> pd.Series:
    return pd.to_numeric(df[col_for(df, vector)], errors="coerce")


DIMENSION_SPECS = [
    {
        "stem": "low-income-rate-lico-at",
        "label": "Low-income rate (LICO-AT, share of applicable population)",
        "vectors": ["v_CA21_1085"],  # Prevalence of low income (LICO-AT, %)
        # Published as a percentage; store as a 0..1 share like the other shares.
        "compute": lambda df: num(df, "v_CA21_1085") / 100.0,
    },
    {
        "stem": "median-employment-income",
        "label": "Median employment income in 2020 among recipients ($)",
        "vectors": ["v_CA21_578"],  # Median employment income among recipients ($)
        "compute": lambda df: num(df, "v_CA21_578"),
    },
    {
        "stem": "french-mother-tongue-share",
        "label": "French mother tongue (share of population)",
        "vectors": [
            "v_CA21_1174",  # Mother tongue — total (denominator)
            "v_CA21_1186",  # Mother tongue — French (single response)
        ],
        "compute": lambda df: (num(df, "v_CA21_1186") / num(df, "v_CA21_1174")).where(num(df, "v_CA21_1174") > 0),
    },
    {
        "stem": "non-official-mother-tongue-share",
        "label": "Non-official mother tongue (share of population)",
        "vectors": [
            "v_CA21_1174",  # Mother tongue — total (denominator)
            "v_CA21_1189",  # Mother tongue — non-official languages
        ],
        "compute": lambda df: (num(df, "v_CA21_1189") / num(df, "v_CA21_1174")).where(num(df, "v_CA21_1174") > 0),
    },
    # Dwelling structural type, as shares of all occupied private dwellings (434).
    # Each is an intensive per-tract share (0..1). Low-rise folds in duplex flats
    # (438) + <5-storey buildings (439).
    {
        "stem": "dwelling-apartment-share",
        "label": "All apartments (share of occupied private dwellings)",
        "vectors": [
            "v_CA21_434",  # Occupied private dwellings — total (denominator)
            "v_CA21_438",  # Apartment or flat in a duplex
            "v_CA21_439",  # Apartment in a building with fewer than five storeys
            "v_CA21_440",  # Apartment in a building with five or more storeys
        ],
        "compute": lambda df: (
            (num(df, "v_CA21_438") + num(df, "v_CA21_439") + num(df, "v_CA21_440"))
            / num(df, "v_CA21_434")
        ).where(num(df, "v_CA21_434") > 0),
    },
    {
        "stem": "dwelling-highrise-share",
        "label": "High-rise / condo, 5+ storeys (share of occupied private dwellings)",
        "vectors": [
            "v_CA21_434",  # Occupied private dwellings — total (denominator)
            "v_CA21_440",  # Apartment in a building with five or more storeys
        ],
        "compute": lambda df: (num(df, "v_CA21_440") / num(df, "v_CA21_434")).where(num(df, "v_CA21_434") > 0),
    },
    {
        "stem": "dwelling-lowrise-share",
        "label": "Low-rise apartments, duplex / <5 storeys (share of occupied private dwellings)",
        "vectors": [
            "v_CA21_434",  # Occupied private dwellings — total (denominator)
            "v_CA21_438",  # Apartment or flat in a duplex
            "v_CA21_439",  # Apartment in a building with fewer than five storeys
        ],
        "compute": lambda df: (
            (num(df, "v_CA21_438") + num(df, "v_CA21_439")) / num(df, "v_CA21_434")
        ).where(num(df, "v_CA21_434") > 0),
    },
    {
        "stem": "dwelling-detached-share",
        "label": "Single-detached house (share of occupied private dwellings)",
        "vectors": [
            "v_CA21_434",  # Occupied private dwellings — total (denominator)
            "v_CA21_435",  # Single-detached house
        ],
        "compute": lambda df: (num(df, "v_CA21_435") / num(df, "v_CA21_434")).where(num(df, "v_CA21_434") > 0),
    },
    # Main mode of commuting, as shares of all employed commuters (7632: employed
    # labour force 15+ with a usual workplace). Each is an intensive per-tract share
    # (0..1). Active folds bike (7650) + walk (7647). non-car is the sum of the
    # non-car modes (7644+7647+7650+7653); it is ~, not exactly, 1 - car because
    # CensusMapper's 25% sample mode cells are independently imputed and don't
    # always sum to the parent total (gap up to ~13% on small tracts, ~0 large).
    {
        "stem": "commute-car-share",
        "label": "Car, truck or van (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7635",  # Car, truck or van
        ],
        "compute": lambda df: (num(df, "v_CA21_7635") / num(df, "v_CA21_7632")).where(num(df, "v_CA21_7632") > 0),
    },
    {
        "stem": "commute-transit-share",
        "label": "Public transit (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7644",  # Public transit
        ],
        "compute": lambda df: (num(df, "v_CA21_7644") / num(df, "v_CA21_7632")).where(num(df, "v_CA21_7632") > 0),
    },
    {
        "stem": "commute-bike-share",
        "label": "Bicycle (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7650",  # Bicycle
        ],
        "compute": lambda df: (num(df, "v_CA21_7650") / num(df, "v_CA21_7632")).where(num(df, "v_CA21_7632") > 0),
    },
    {
        "stem": "commute-walk-share",
        "label": "Walked (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7647",  # Walked
        ],
        "compute": lambda df: (num(df, "v_CA21_7647") / num(df, "v_CA21_7632")).where(num(df, "v_CA21_7632") > 0),
    },
    {
        "stem": "commute-active-share",
        "label": "Active commute, bike + walk (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7650",  # Bicycle
            "v_CA21_7647",  # Walked
        ],
        "compute": lambda df: (
            (num(df, "v_CA21_7650") + num(df, "v_CA21_7647")) / num(df, "v_CA21_7632")
        ).where(num(df, "v_CA21_7632") > 0),
    },
    {
        "stem": "commute-non-car-share",
        "label": "Non-private-car, transit + bike + walk + other (share of main-mode commuters)",
        "vectors": [
            "v_CA21_7632",  # Main mode of commuting — total (denominator)
            "v_CA21_7644",  # Public transit
            "v_CA21_7650",  # Bicycle
            "v_CA21_7647",  # Walked
            "v_CA21_7653",  # Other method
        ],
        "compute": lambda df: (
            (num(df, "v_CA21_7644") + num(df, "v_CA21_7650") + num(df, "v_CA21_7647") + num(df, "v_CA21_7653"))
            / num(df, "v_CA21_7632")
        ).where(num(df, "v_CA21_7632") > 0),
    },
    # --- Demographic composition (2021) ---
    {
        "stem": "visible-minority-share",
        "label": "Visible minority (share of population)",
        "vectors": [
            "v_CA21_1",     # Total population
            "v_CA21_4875",  # Visible minority (any group)
        ],
        "compute": lambda df: (num(df, "v_CA21_4875") / num(df, "v_CA21_1")).where(num(df, "v_CA21_1") > 0),
    },
    {
        "stem": "median-income",
        "label": "Median total income ($)",
        "vectors": [
            "v_CA21_560",  # Median total income (dollar level, single vector)
        ],
        "compute": lambda df: num(df, "v_CA21_560"),
    },
    {
        "stem": "postsecondary-education-share",
        "label": "Postsecondary credential (share of population 15+)",
        "vectors": [
            "v_CA21_5817",  # Population 15+ with a credential (denominator)
            "v_CA21_5826",  # Population 15+ with postsecondary credential
        ],
        "compute": lambda df: (num(df, "v_CA21_5826") / num(df, "v_CA21_5817")).where(num(df, "v_CA21_5817") > 0),
    },
    {
        "stem": "single-person-household-share",
        "label": "Single-person households (share of total households)",
        "vectors": [
            "v_CA21_443",  # Total occupied private dwellings (households)
            "v_CA21_444",  # Single-person households
        ],
        "compute": lambda df: (num(df, "v_CA21_444") / num(df, "v_CA21_443")).where(num(df, "v_CA21_443") > 0),
    },
    {
        "stem": "labour-force-participation",
        "label": "Labour-force participation rate (% of population 15+)",
        "vectors": [
            "v_CA21_6492",  # Population 15+ (denominator)
            "v_CA21_6495",  # Labour force 15+
        ],
        "compute": lambda df: (num(df, "v_CA21_6495") / num(df, "v_CA21_6492")).where(num(df, "v_CA21_6492") > 0),
    },
    {
        "stem": "senior-65-plus-share",
        "label": "Population 65 and over (share of population)",
        "vectors": [
            "v_CA21_1",   # Total population
            "v_CA21_251", # Population 65 and over
        ],
        "compute": lambda df: (num(df, "v_CA21_251") / num(df, "v_CA21_1")).where(num(df, "v_CA21_1") > 0),
    },
    {
        "stem": "immigrant-share",
        "label": "Immigrants (share of population)",
        "vectors": [
            "v_CA21_4406",  # Total population (denominator for immigration status)
            "v_CA21_4412",  # Immigrants
        ],
        "compute": lambda df: (num(df, "v_CA21_4412") / num(df, "v_CA21_4406")).where(num(df, "v_CA21_4406") > 0),
    },
]

_STEMS = {s["stem"] for s in DIMENSION_SPECS}


def write_csv(df: pd.DataFrame, values: pd.Series, label: str, stem: str) -> None:
    """Write context columns + one value column (named `label`, last) to stem.csv."""
    context = [c for c in CONTEXT_COLS if c in df.columns]
    out = df[context].copy()
    out[label] = values
    path = DATA_DIR / f"{stem}.csv"
    out.to_csv(path, index=False)
    present = values.notna().sum()
    print(f"  {stem}.csv  ({present}/{len(out)} tracts with a value)")


def main(argv: list[str] | None = None) -> None:
    args = argv if argv is not None else sys.argv[1:]
    requested = args or [s["stem"] for s in DIMENSION_SPECS]
    unknown = [a for a in requested if a not in _STEMS]
    if unknown:
        raise SystemExit(
            f"unknown stem(s): {', '.join(unknown)}\nvalid: {', '.join(sorted(_STEMS))}"
        )
    specs = [s for s in DIMENSION_SPECS if s["stem"] in requested]
    needed = sorted({v for s in specs for v in s["vectors"]})

    pc.set_api_key(API_KEY, install=True)
    df = pc.get_census(
        dataset=DATASET,
        regions={"CSD": [TORONTO_CSD]},
        vectors=needed,
        level="CT",
        quiet=True,
    )
    print(f"Fetched {len(df)} census tracts for {len(specs)} dimension(s): {', '.join(needed)}")

    for s in specs:
        write_csv(df, s["compute"](df), s["label"], s["stem"])


if __name__ == "__main__":
    main()
