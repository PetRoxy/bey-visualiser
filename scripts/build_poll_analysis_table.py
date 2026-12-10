"""Prebake a per-polling-division analysis table: vote shares + census dimensions.

Produces one tidy row per polling division so the frontend can run a bivariate
regression live ("how did <dimension> correlate with support for <candidate>?")
without touching GeoPandas or the crosswalk in the browser. The expensive,
Python-only step — areal interpolation of census tracts onto polls — is done here
once; the browser just reads the table and fits an OLS over ~188 points, which is
sub-millisecond (see HANDOFF note at the bottom of public/data/README.md).

Why a prebaked JOIN and not prebaked regression RESULTS: the regression is cheap
and the interesting flexibility (pick any candidate x any dimension, scatter plot,
drop low-turnout polls) is all client-side. The apportionment is what's costly and
offline-only, so that's what we bake.

Inputs (all under public/data):
  - byelection-2026/results-<district>.geojson   vote counts per poll (map_election_results.py)
  - crosswalks/tracts-to-byelection-polls.json   area weights tract->poll (build_census_crosswalk.py)
  - the census CSVs listed in DIMENSIONS below (keyed by census-tract GeoUID)

Each census value is apportioned to a poll by w_tract (intersection / tract area),
i.e. a tract's count is split across the polls that carve it up by area share. A
dimension's per-poll RATE is then numerator_poll / denominator_poll, both
apportioned — the correct areal-interpolation of a rate.

IMPORTANT (data gap, 2026-12): the census CSVs in this repo each carry only the
theme TOTAL (a population base), not the category breakdown. So the only clean
rate available today is % renter; income/commute are weak age-structure proxies,
NOT income level. The genuine dimensions (median income $, % by ethnic origin,
% with a degree, low-income rate, visible-minority shares) arrive when the blocked
`breakdowns/` download lands — add them to DIMENSIONS then and re-run; the table
schema does not change.

Usage:
    python scripts/build_poll_analysis_table.py [results.geojson] [crosswalk.json] [out.json]
    # defaults build the 35007 table:
    python scripts/build_poll_analysis_table.py
"""

import json
import sys
from pathlib import Path

from census_poll_dimensions import (
    DATA,
    PENDING_DIMENSIONS,
    dimensions_manifest,
    load_dimension_sources,
    poll_census,
)

DEFAULT_RESULTS = DATA / "byelection-2026" / "results-35007.geojson"
DEFAULT_CROSSWALK = DATA / "crosswalks" / "tracts-to-byelection-polls.json"
DEFAULT_OUT = DATA / "byelection-2026" / "poll-analysis-35007.json"


def main() -> None:
    args = sys.argv[1:]
    results_path = Path(args[0]) if len(args) > 0 else DEFAULT_RESULTS
    crosswalk_path = Path(args[1]) if len(args) > 1 else DEFAULT_CROSSWALK
    out_path = Path(args[2]) if len(args) > 2 else DEFAULT_OUT

    geo = json.loads(results_path.read_text())
    candidates = geo["candidates"]
    districts = geo.get("districts", [])
    district = districts[0] if districts else None
    print(f"{results_path.name}: {len(candidates)} candidates, district {district}")

    # Per-poll vote outcome, keyed by "FED-PD" to match the crosswalk poll ids.
    outcome: dict[str, dict] = {}
    for f in geo["features"]:
        props = f["properties"]
        res = props.get("results")
        if not res or not res.get("votes"):  # merged / unmatched polls carry no votes
            continue
        pid = f"{int(props['FED_NUM'])}-{int(props['PD_NUM'])}"
        total = res["total_votes"]
        outcome[pid] = {
            "pd": int(props["PD_NUM"]),
            "electors": res.get("electors"),
            "total_votes": total,
            "turnout": res.get("turnout"),
            "winner": res.get("winner"),
            "shares": {
                c: round(res["votes"].get(c, 0) / total, 4) if total else None
                for c in candidates
            },
        }
    print(f"  {len(outcome)} polls with vote counts")

    cw = json.loads(crosswalk_path.read_text())
    crosswalk = cw["crosswalk"]
    denoms, numerators = load_dimension_sources()

    # Join: only polls that have BOTH a vote outcome and crosswalk coverage.
    polls = []
    missing_cover = 0
    for pid, out in outcome.items():
        parts = crosswalk.get(pid)
        if not parts:
            missing_cover += 1
            continue
        polls.append({**out, **poll_census(parts, denoms, numerators)})
    polls.sort(key=lambda p: p["pd"])
    print(
        f"  {len(polls)} polls in table"
        + (f" ({missing_cover} had votes but no tract overlap)" if missing_cover else "")
    )

    payload = {
        "district": district,
        "n_polls": len(polls),
        "source": {
            "results": results_path.name,
            "crosswalk": crosswalk_path.name,
            "tracts": cw.get("tracts"),
        },
        "candidates": candidates,
        "dimensions": dimensions_manifest(),
        "pending_dimensions": PENDING_DIMENSIONS,
        "polls": polls,
    }
    out_path.write_text(json.dumps(payload))
    size_kb = out_path.stat().st_size // 1024
    print(f"-> {out_path} ({len(polls)} polls, {len(payload['dimensions'])} dimensions, {size_kb} KB)")


if __name__ == "__main__":
    main()
