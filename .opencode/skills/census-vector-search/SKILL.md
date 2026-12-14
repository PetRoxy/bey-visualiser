---
name: census-vector-search
description: Add a new census-derived regression dimension to the poll-analysis tables. Use when the user asks to add/derive a census variable (income, language, dwelling type, education, minority, etc.) as a per-poll regression X, or when a "pending" dimension needs its real CensusMapper breakdown vectors. Covers the discover → formula → wire → download → build → verify pipeline end to end.
---

# Census vector search → regression dimension

This project expresses census variables as regression dimensions on by-election polls.
A new dimension is added by fetching its CensusMapper breakdown vectors, writing a
per-tract CSV, registering it in the dimension registry, and rebuilding the analysis
tables. The frontend consumes dimensions dynamically, so **no TypeScript changes are
needed** for a new key.

## Pipeline (do in order)

1. **Discover vectors** — find the CensusMapper vector id(s) for the variable.
2. **Define the formula** — intensive share/ratio vs. extensive count.
3. **Wire** it into `download_regression_dimensions.py` (a `DIMENSION_SPEC`) and
   `census_poll_dimensions.py` (a `DIMENSIONS` entry).
4. **Download** — fetch only the requested vectors (CLI-scoped).
5. **Build** — re-run the analysis-table builders.
6. **Verify** — confirm the new key is in the output JSON with full coverage.

## 1. Discover vectors

`pycancensus` is pinned to `==0.3.0` (`requirements.txt`), venv at `.venv/bin/python`.
Verify a signature before trusting it:
`/Users/roxanna.petkova/Projects-Personal/bey-visualiser/.venv/bin/python -c
"import inspect, pycancensus as pc; print(inspect.signature(<func>))"`.

| Function | Purpose |
|---|---|
| `pc.find_census_vectors(query, dataset, type='all', query_type='exact', quiet=True)` | search by name / id (exact, semantic, or keyword) |
| `pc.child_census_vectors(vectors, dataset=None, leaves_only=False, max_level=None, keep_parent=False)` | children of a parent vector (a total's breakdown) |
| `pc.parent_census_vectors(vectors, dataset=None)` | parents of a vector |
| `pc.search_census_vectors(search_term, dataset, type_filter=None, quiet=True)` | keyword search |
| `pc.list_census_vectors(dataset)` | list every vector (huge — use sparingly) |

Set the key once: `pc.set_api_key(API_KEY, install=True)` (the key lives in
`download_regression_dimensions.py`; do not print it).

Dataset `CA21`, region `{"CSD": ["3520005"]}` (Toronto), `level="CT"`.

Typical flow: find a parent total, then `pc.child_census_vectors([parent])` to get the
breakdown. **Note:** `child_census_vectors` does **not** accept `quiet=`.

## 2. Define the formula — the key decision

Decide whether the value is **intensive** (a share 0..1, or a dollar level — averaged
across the tracts a poll spans) or **extensive** (a count — turned into a rate
numerator/denominator).

- **Intensive** → add `"agg": "mean"` to the `DIMENSIONS` entry; it is moved onto a poll
  as a population-weighted mean via `weighted_mean()`.
- **Extensive** → omit `agg`; it becomes `numerator_poll / denominator_poll`
  (`apportion()`), so it needs a `denom` base and ideally a numerator CSV.

Shares: numerator vector(s) ÷ a total/denominator vector, guarded by
`.where(denom > 0)` to avoid divide-by-zero. Published percentages (e.g. a LICO %) are
÷100 to store as 0..1.

## 3. Wire it in

**`scripts/download_regression_dimensions.py`** — append a spec to `DIMENSION_SPECS`.
Fields: `stem` (output CSV name, no extension), `label`, `vectors` (the exact
`v_CA21_xxx` ids to fetch), `compute` (a lambda turning the fetched frame into a per-tract
value series). Use the `num(df, "v_CA21_xxx")` helper for a coerced numeric column.
Example (intensive share):

```python
{
    "stem": "dwelling-highrise-share",
    "label": "High-rise / condo, 5+ storeys (share of occupied private dwellings)",
    "vectors": ["v_CA21_434", "v_CA21_440"],
    "compute": lambda df: (num(df, "v_CA21_440") / num(df, "v_CA21_434")).where(num(df, "v_CA21_434") > 0),
},
```

The output CSV is `context columns (GeoUID, Region Name, Population, Dwellings,
Households) + the single value column (named `label`, last)`.

**`scripts/census_poll_dimensions.py`** — append to `DIMENSIONS`. Fields: `key`
(camelCase id the frontend uses), `label`, `file` (the `stem` from above, or a
filename substring `find_csv` will match), `denom` (`"population"`|`"households"`|
`"dwellings"` — the weighting base), `quality` (`"good"`|`"proxy"`), `note`
(provenance: which vector(s) and how it's computed). For intensive values add
`"agg": "mean"`. If the theme was in `PENDING_DIMENSIONS`, remove it there.

## 4. Download

```
.venv/bin/python scripts/download_regression_dimensions.py <stem> [<stem> ...]
```

No args fetches all specs. Pass specific stems to hit the API only for those vectors
(the script unions the requested specs' `vectors`, so it never fetches data it won't
write). Writes `public/data/<stem>.csv`.

## 5. Build

Both builders import `load_dimension_sources` / `poll_census` / `dimensions_manifest`
from `census_poll_dimensions`, so one registry edit reaches both.

```
.venv/bin/python scripts/build_poll_analysis_table.py          # federal by-election
.venv/bin/python scripts/build_municipal_analysis_table.py      # city council
```

Each prints the dim keys it found. Re-run any output file that should carry the new key
(e.g. `public/data/byelection-2026/poll-analysis-35007.json`).

## 6. Verify

Open the rebuilt JSON and confirm the new `key` is present in `dimensions` and has full
poll coverage in every `poll.dims` (no `None`s beyond expected sparse tracts). For an
identity (e.g. `apartment == highrise + lowrise`) check it holds within rounding
(±0.0001 at 4-decimal precision).

## Checks before claiming done

```
npx tsc -b --force      # exit 0
npm run lint            # oxlint; 3 pre-existing set-state-in-effect warnings in
                        # src/components/Map.tsx are acceptable — no new errors
```

`Map.tsx` is not touched by adding a dimension; the frontend reads dims dynamically.
