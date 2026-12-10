"""Shared census-dimension apportionment for the poll-analysis-table builders.

Both build_poll_analysis_table.py (federal by-election) and
build_municipal_analysis_table.py (city council) express the same census
dimensions on their polls; this module is the single source of that logic so the
dimension registry only has to be edited in one place (notably when the blocked
`breakdowns/` download lands and the real rate columns become available).

A census value is moved onto a poll by w_tract (intersection area / tract area):
a tract's count is split across the polls that carve it up, by area share. A
dimension's per-poll RATE is numerator_poll / denominator_poll, both apportioned.

IMPORTANT (data gap, 2026-12): the census CSVs in this repo each carry only the
theme TOTAL (a population base), not the category breakdown, so the only clean
rate today is % renter; income/commute are weak age-structure proxies, NOT income
level. Genuine dimensions (median income $, % by ethnic origin, % with a degree,
low-income rate, visible-minority shares) arrive with `breakdowns/` — add them to
DIMENSIONS then; downstream builders and their output schema don't change.
"""

import sys
from pathlib import Path

import pandas as pd

DATA = Path(__file__).resolve().parent.parent / "public" / "data"

# One entry per offered regression X. `file` is a substring of the census CSV
# name; the numerator is that CSV's single value column (the last one). `denom`
# names an apportioned base ("population"|"households"|"dwellings"). `quality`:
#   good  - a real composition rate
#   proxy - a base/population ratio with only weak signal (documented, not income)
DIMENSIONS = [
    {
        "key": "renter_pct",
        "label": "Renter households (%)",
        "file": "renter.csv",
        "denom": "households",
        "quality": "good",
        "note": "Renter households / total households. The one clean "
        "socioeconomic rate available before the breakdowns download.",
    },
    {
        "key": "income_earner_rate",
        "label": "Income earners / population (proxy)",
        "file": "income-statistics-in-2020",
        "denom": "population",
        "quality": "proxy",
        "note": "NOT income level. The CSV's value is a COUNT of persons 15+ with "
        "income statistics, so this is an age/labour-force structure proxy. True "
        "median income ($) awaits the blocked breakdowns.",
    },
    {
        "key": "commuter_rate",
        "label": "Commuters / population (proxy)",
        "file": "total-main-mode-of-commuting",
        "denom": "population",
        "quality": "proxy",
        "note": "Employed labour force with a usual workplace / population. Weak "
        "employment-intensity proxy; mode split (transit/car/bike) awaits breakdowns.",
    },
]

# Themes present as CSVs but carrying only a base total today — surfaced to the
# frontend as "coming" so the UI can show the intended dimension list honestly.
PENDING_DIMENSIONS = [
    "Median household income ($)",
    "Low-income rate (LIM / LICO)",
    "Visible-minority shares (by group)",
    "Ethnic or cultural origin (by group)",
    "Highest certificate / degree attainment",
    "Mother tongue / language at home (by language)",
    "Dwelling structural type",
]


def find_csv(fragment: str) -> Path:
    """The one CSV whose name contains `fragment` (exact filename or substring)."""
    exact = DATA / fragment
    if exact.exists():
        return exact
    hits = [p for p in sorted(DATA.glob("*.csv")) if fragment in p.name]
    if not hits:
        sys.exit(f"no census CSV matching '{fragment}' in {DATA}")
    return hits[0]


def tract_series(csv_path: Path, column) -> dict[str, float]:
    """Read one numeric column of a census CSV into {GeoUID: value}. `column` is a
    header name or an integer position (e.g. -1 for the value column)."""
    df = pd.read_csv(csv_path, dtype=str)
    if "GeoUID" not in df.columns:
        sys.exit(f"{csv_path.name} has no GeoUID column")
    col = df.columns[column] if isinstance(column, int) else column
    out = {}
    for _, r in df.iterrows():
        v = pd.to_numeric(r[col], errors="coerce")
        if pd.notna(v):
            out[str(r["GeoUID"])] = float(v)
    return out


def apportion(parts: list[dict], tract_vals: dict[str, float]) -> float:
    """Sum tract value * w_tract over the tracts overlapping one poll."""
    return sum(tract_vals[p["ctuid"]] * p["w_tract"] for p in parts if p["ctuid"] in tract_vals)


def load_dimension_sources() -> tuple[dict, dict]:
    """Return (denoms, numerators): tract-level {GeoUID: value} dicts. Denominators
    (population/households/dwellings) are identical across every census CSV, so
    they're read once from the first dimension's file."""
    base = find_csv(DIMENSIONS[0]["file"])
    denoms = {
        "population": tract_series(base, "Population"),
        "households": tract_series(base, "Households"),
        "dwellings": tract_series(base, "Dwellings"),
    }
    numerators = {d["key"]: tract_series(find_csv(d["file"]), -1) for d in DIMENSIONS}
    return denoms, numerators


def poll_census(parts: list[dict], denoms: dict, numerators: dict) -> dict:
    """Per-poll {population, households, dims{}} for one poll's crosswalk parts."""
    dims = {}
    for d in DIMENSIONS:
        num = apportion(parts, numerators[d["key"]])
        den = apportion(parts, denoms[d["denom"]])
        dims[d["key"]] = round(num / den, 4) if den else None
    return {
        "population": round(apportion(parts, denoms["population"]), 1),
        "households": round(apportion(parts, denoms["households"]), 1),
        "dims": dims,
    }


def dimensions_manifest() -> list[dict]:
    """The dimension list for the output file's `dimensions` field (no file paths)."""
    return [{k: d[k] for k in ("key", "label", "quality", "note")} for d in DIMENSIONS]
