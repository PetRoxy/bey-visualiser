"""Shared census-dimension apportionment for the poll-analysis-table builders.

Both build_poll_analysis_table.py (federal by-election) and
build_municipal_analysis_table.py (city council) express the same census
dimensions on their polls; this module is the single source of that logic so the
dimension registry only has to be edited in one place (notably when the blocked
`breakdowns/` download lands and the real rate columns become available).

A census value is moved onto a poll by w_tract (intersection area / tract area):
a tract's count is split across the polls that carve it up, by area share. A
dimension's per-poll RATE is numerator_poll / denominator_poll, both apportioned.

NOTE on data sources: the original "theme total" CSVs (income-statistics,
total-main-mode-of-commuting, etc.) carry only a population base, so income_earner
and commuter are weak age-structure PROXIES, not real rates. The genuine
breakdown columns (low-income rate, median employment income, mother-tongue shares)
are fetched separately by download_regression_dimensions.py and marked "good".
Still pending (see PENDING_DIMENSIONS): household income, visible minority, ethnic
origin, education — add them to DIMENSIONS as they land; the downstream builders
and output schema don't change.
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
    # Genuine breakdown dimensions (download_regression_dimensions.py). Each value is
    # an intensive per-tract quantity (a share or a dollar level), so it is moved
    # onto a poll as a population-weighted mean ("mean" agg), not a count ratio;
    # `denom` names the weighting base.
    {
        "key": "lowincome_lico_pct",
        "label": "Low-income rate (LICO-AT, %)",
        "file": "low-income-rate-lico-at",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Prevalence of low income (LICO after-tax), CensusMapper v_CA21_1085, "
        "as a share of the applicable population; population-weighted onto polls.",
    },
    {
        "key": "median_employment_income",
        "label": "Median employment income ($)",
        "file": "median-employment-income",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Median 2020 employment income among recipients ($), v_CA21_578; a "
        "population-weighted mean of tract medians (an areal approximation).",
    },
    {
        "key": "french_mother_tongue_pct",
        "label": "French mother tongue (%)",
        "file": "french-mother-tongue-share",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Single-response French mother tongue (v_CA21_1186) / mother-tongue "
        "total; population-weighted onto polls.",
    },
    {
        "key": "nonofficial_mother_tongue_pct",
        "label": "Non-official mother tongue (%)",
        "file": "non-official-mother-tongue-share",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Non-official-language mother tongue (v_CA21_1189) / mother-tongue "
        "total; population-weighted onto polls.",
    },
    # Dwelling structural type, as shares of all occupied private dwellings
    # (v_CA21_434). Each is an intensive per-tract share (0..1); low-rise folds
    # in duplex flats (438) + <5-storey buildings (439).
    {
        "key": "apartment_pct",
        "label": "All apartments (%)",
        "file": "dwelling-apartment-share",
        "denom": "dwellings",
        "agg": "mean",
        "quality": "good",
        "note": "All apartments — duplex flat (v_CA21_438) + <5-storey (439) + "
        "5+-storey (440) — as a share of occupied private dwellings (434); "
        "dwellings-weighted onto polls.",
    },
    {
        "key": "highrise_pct",
        "label": "High-rise / condo, 5+ storeys (%)",
        "file": "dwelling-highrise-share",
        "denom": "dwellings",
        "agg": "mean",
        "quality": "good",
        "note": "Apartment in a 5+-storey building (v_CA21_440) as a share of "
        "occupied private dwellings (434); dwellings-weighted onto polls.",
    },
    {
        "key": "lowrise_apartment_pct",
        "label": "Low-rise apartments, duplex / <5 storeys (%)",
        "file": "dwelling-lowrise-share",
        "denom": "dwellings",
        "agg": "mean",
        "quality": "good",
        "note": "Duplex flat (v_CA21_438) + <5-storey building (439) as a share of "
        "occupied private dwellings (434); dwellings-weighted onto polls.",
    },
    {
        "key": "detached_pct",
        "label": "Single-detached house (%)",
        "file": "dwelling-detached-share",
        "denom": "dwellings",
        "agg": "mean",
        "quality": "good",
        "note": "Single-detached house (v_CA21_435) as a share of occupied private "
        "dwellings (434); dwellings-weighted onto polls.",
    },
    # Main mode of commuting, as shares of all employed commuters (v_CA21_7632:
    # employed labour force 15+ with a usual workplace). Each is an intensive
    # per-tract share (0..1); active folds bike + walk, and non-car is the sum of
    # the non-car modes (transit + bike + walk + other). CensusMapper's mode cells
    # are 25% sample, independently imputed, so the five modes don't always sum to
    # the total: non-car is ~, not exactly, 1 - car (gap up to ~13% on small
    # tracts, ~0 on large ones).
    {
        "key": "car_commute_pct",
        "label": "Car, truck or van commute (%)",
        "file": "commute-car-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Car/truck/van main mode (v_CA21_7635) as a share of all main-mode "
        "commuters (7632); population-weighted onto polls.",
    },
    {
        "key": "transit_commute_pct",
        "label": "Public transit commute (%)",
        "file": "commute-transit-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Public-transit main mode (v_CA21_7644) as a share of all main-mode "
        "commuters (7632); population-weighted onto polls.",
    },
    {
        "key": "bike_commute_pct",
        "label": "Bicycle commute (%)",
        "file": "commute-bike-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Bicycle main mode (v_CA21_7650) as a share of all main-mode "
        "commuters (7632); population-weighted onto polls.",
    },
    {
        "key": "walk_commute_pct",
        "label": "Walked commute (%)",
        "file": "commute-walk-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Walked main mode (v_CA21_7647) as a share of all main-mode "
        "commuters (7632); population-weighted onto polls.",
    },
    {
        "key": "active_commute_pct",
        "label": "Active commute, bike + walk (%)",
        "file": "commute-active-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Bicycle (v_CA21_7650) + walked (7647) as a share of all main-mode "
        "commuters (7632); population-weighted onto polls.",
    },
    {
        "key": "non_car_commute_pct",
        "label": "Non-private-car commute, transit + bike + walk + other (%)",
        "file": "commute-non-car-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Transit (7644) + bike (7650) + walk (7647) + other (7653) as a "
        "share of all main-mode commuters (7632). NOT exactly 1 - car (7635): the "
        "CensusMapper 25% sample mode cells are independently imputed and don't "
        "always sum to the parent total, so non-car differs from 1 - car by up to "
        "~13% on small tracts (~0 on large ones).",
    },
    # Demographic composition, as shares of the tract population (or households).
    # Each is an intensive per-tract share (0..1), population-weighted onto polls.
    {
        "key": "visible_minority_pct",
        "label": "Visible minority (%)",
        "file": "visible-minority-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Visible-minority population (v_CA21_4875) as a share of total "
        "population (v_CA21_1); population-weighted onto polls.",
    },
    {
        "key": "median_income",
        "label": "Median total income ($)",
        "file": "median-income.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Median 2020 total income ($) (v_CA21_560); a population-weighted "
        "mean of tract medians (an areal approximation).",
    },
    {
        "key": "postsecondary_pct",
        "label": "Postsecondary credential (%)",
        "file": "postsecondary-education-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Population 15+ with a postsecondary credential (v_CA21_5826) as a "
        "share of population 15+ with a credential (v_CA21_5817); "
        "population-weighted onto polls.",
    },
    {
        "key": "single_person_pct",
        "label": "Single-person households (%)",
        "file": "single-person-household-share.csv",
        "denom": "households",
        "agg": "mean",
        "quality": "good",
        "note": "Single-person households (v_CA21_444) as a share of occupied "
        "private dwellings (v_CA21_443); households-weighted onto polls.",
    },
    {
        "key": "labour_force_pct",
        "label": "Labour-force participation (%)",
        "file": "labour-force-participation.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Labour force 15+ (v_CA21_6495) as a share of population 15+ "
        "(v_CA21_6492); population-weighted onto polls.",
    },
    {
        "key": "senior_65_pct",
        "label": "Population 65 and over (%)",
        "file": "senior-65-plus-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Population 65 and over (v_CA21_251) as a share of total "
        "population (v_CA21_1); population-weighted onto polls.",
    },
    {
        "key": "immigrant_pct",
        "label": "Immigrants (%)",
        "file": "immigrant-share.csv",
        "denom": "population",
        "agg": "mean",
        "quality": "good",
        "note": "Immigrants (v_CA21_4412) as a share of total population "
        "(v_CA21_4406); population-weighted onto polls.",
    },
]

# Themes present as CSVs but carrying only a base total today — surfaced to the
# frontend as "coming" so the UI can show the intended dimension list honestly.
PENDING_DIMENSIONS = [
    "Median household income ($)",  # delivered dim is employment income, not household
    "Visible-minority shares (by group)",
    "Ethnic or cultural origin (by group)",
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


def weighted_mean(
    parts: list[dict], values: dict[str, float], weights: dict[str, float]
) -> float | None:
    """Population-weighted mean of an intensive per-tract value onto one poll:
    sum(value * weight * w_tract) / sum(weight * w_tract), over the tracts that
    carry both a value and a weight. Used for shares / dollar levels, which are
    averaged (not summed) across the tracts a poll spans. None if no weight lands."""
    vw = 0.0
    w = 0.0
    for p in parts:
        c = p["ctuid"]
        if c in values and c in weights:
            ww = weights[c] * p["w_tract"]
            vw += values[c] * ww
            w += ww
    return round(vw / w, 4) if w > 0 else None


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
        if d.get("agg") == "mean":
            # Intensive value (share/$): population-weighted average across tracts.
            dims[d["key"]] = weighted_mean(parts, numerators[d["key"]], denoms[d["denom"]])
        else:
            # Extensive counts: a true rate numerator_poll / denominator_poll.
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
