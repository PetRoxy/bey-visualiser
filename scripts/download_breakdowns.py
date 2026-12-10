"""Download category breakdowns for each census dataset shown on the map.

For every dataset we display (e.g. ethnic origin), this fetches the parent
"total" vector plus all of its descendant category vectors (e.g. Bengali) for
every census tract in the City of Toronto, and writes one JSON file per dataset
to public/data/breakdowns/. The frontend reads these to colour tracts by the
percentage a chosen category makes up of that dataset's total.

Usage:
    python scripts/download_breakdowns.py
"""

import json
import re
import time
from pathlib import Path

import pandas as pd
import pycancensus as pc

TORONTO_CSD = "3520005"
DATASET = "CA21"

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "data" / "breakdowns"

# Datasets to publish, keyed by their parent "total" vector. Only compositional
# datasets are listed — ones whose categories are counts that sum toward the
# total, so category / total is a meaningful percentage. (Renter has no child
# categories, and median-dollar statistics aren't percentages, so they're out.)
DATASETS = [
    ("v_CA21_4917", "Ethnic or cultural origin"),
    ("v_CA21_4872", "Visible minority"),
    ("v_CA21_1174", "Mother tongue"),
    ("v_CA21_2200", "Language most often at home"),
    ("v_CA21_2167", "All languages spoken at home"),
    ("v_CA21_5817", "Highest certificate, diploma or degree"),
    ("v_CA21_434", "Dwelling type"),
    ("v_CA21_7632", "Main mode of commuting"),
    ("v_CA21_761", "Employment income groups"),
    ("v_CA21_1055", "LICO low-income status (by age)"),
    ("v_CA21_1010", "LIM low-income status (by age)"),
]

# Income statistics is a dollar figure, not a composition, so it's shown as
# income deciles instead of a category percentage. We fetch both the median and
# the average total income per recipient and keep whichever covers more tracts.
INCOME_METRICS = [
    ("v_CA21_560", "Median total income among recipients ($)"),
    ("v_CA21_605", "Average total income among recipients ($)"),
]


# The CensusMapper API rejects large multi-vector requests and throttles rapid
# ones (both surface as an auth error), so vectors are fetched in modest batches,
# paced apart, and joined on GeoUID.
# The CensusMapper free API throttles by a rolling burst budget (over-budget
# requests get rejected as a misleading auth error). Fewer, larger batches mean
# fewer requests to pace; generous pauses let the budget recover between them.
# Successful batches are cached to disk, so keep the batch size fixed to let
# reruns resume from cache. Don't hit the API from anything else while this runs.
VECTOR_BATCH = 50
BATCH_PAUSE = 40  # seconds between batches, to let the burst budget recover


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80]


def fetch_batch_with_retry(batch: list[str], tries: int = 6) -> pd.DataFrame:
    """Fetch one batch, backing off and retrying on the throttle/auth error.
    Successful batches are cached to disk by pycancensus, so re-running the
    script resumes rather than re-fetching."""
    for attempt in range(tries):
        try:
            return pc.get_census(
                dataset=DATASET,
                regions={"CSD": [TORONTO_CSD]},
                vectors=batch,
                level="CT",
            )
        except Exception as e:
            if attempt == tries - 1:
                raise
            wait = 60 * (attempt + 1)
            print(f"    retry in {wait}s after {type(e).__name__}")
            time.sleep(wait)


def fetch_vectors(vector_ids: list[str]) -> pd.DataFrame:
    """Fetch the given vectors for every Toronto census tract, batching to stay
    under the API's per-request vector limit, and join the batches on GeoUID."""
    merged = None
    batches = range(0, len(vector_ids), VECTOR_BATCH)
    for n, i in enumerate(batches):
        if n > 0:
            time.sleep(BATCH_PAUSE)
        batch = vector_ids[i : i + VECTOR_BATCH]
        df = fetch_batch_with_retry(batch)
        if merged is None:
            merged = df
        else:
            new_cols = [c for c in df.columns if c not in merged.columns]
            merged = merged.merge(df[["GeoUID"] + new_cols], on="GeoUID", how="outer")
    return merged


def descendants(vectors: pd.DataFrame, root: str):
    """Return [(vector, label, depth)] for every descendant of root, in a
    stable depth-first (parent-before-children) order, where depth is the
    number of hops below the root (root's direct children = 1)."""
    out = []

    def walk(parent: str, depth: int):
        kids = vectors[vectors["parent_vector"] == parent]
        for _, r in kids.iterrows():
            out.append((r["vector"], r["label"], depth))
            walk(r["vector"], depth + 1)

    walk(root, 1)
    return out


def main() -> None:
    pc.set_api_key("CensusMapper_fcc733de46be9855cdf361f2411e77f8", install=True)
    vectors = pc.list_census_vectors(DATASET)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    index = []

    for parent, name in DATASETS:
        slug = slugify(name)
        out_path = OUT_DIR / f"{slug}.json"
        cats = descendants(vectors, parent)
        cat_ids = [c[0] for c in cats]

        # Resume support: skip datasets already written on a previous run.
        if out_path.exists():
            print(f"{name}: already written, skipping")
            index.append(
                {"slug": slug, "name": name, "mode": "composition", "categories": len(cat_ids)}
            )
            continue

        print(f"{name}: {len(cat_ids)} categories")
        try:
            df = fetch_vectors([parent] + cat_ids)
        except Exception as e:
            print(f"  !! failed, skipping for now: {type(e).__name__}")
            continue

        # get_census returns columns like "v_CA21_5331: Bengali"; map each
        # vector id to its actual column name.
        col_for = {}
        for col in df.columns:
            if col.startswith("v_"):
                vid = col.split(":", 1)[0].strip()
                col_for[vid] = col

        total_col = col_for.get(parent)
        values = {}
        for _, row in df.iterrows():
            geouid = str(row["GeoUID"])
            total = row.get(total_col)
            if pd.isna(total):
                continue
            entry = {"_total": float(total)}
            for vid in cat_ids:
                col = col_for.get(vid)
                if col is None:
                    continue
                val = row.get(col)
                entry[vid] = None if pd.isna(val) else float(val)
            values[geouid] = entry

        payload = {
            "name": name,
            "mode": "composition",
            "parent": parent,
            "categories": [
                {"id": vid, "label": label, "depth": depth}
                for vid, label, depth in cats
            ],
            "values": values,
        }
        out_path.write_text(json.dumps(payload))
        print(f"  -> {out_path.name} ({len(values)} tracts, {out_path.stat().st_size // 1024} KB)")
        index.append(
            {"slug": slug, "name": name, "mode": "composition", "categories": len(cat_ids)}
        )

    income = build_income_deciles()
    if income:
        index.append(income)

    (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
    print(f"\nWrote {len(index)}/{len(DATASETS) + 1} datasets + index.json to {OUT_DIR}")


def build_income_deciles() -> dict | None:
    """Fetch median and average total income per tract, keep whichever covers
    more tracts, bucket tracts into deciles (1 = lowest 10%), and write it out."""
    name = "Income statistics (deciles)"
    slug = "income-statistics-deciles"
    if (OUT_DIR / f"{slug}.json").exists():
        print(f"{name}: already written, skipping")
        return {"slug": slug, "name": name, "mode": "decile"}

    metric_ids = [m[0] for m in INCOME_METRICS]
    try:
        df = fetch_vectors(metric_ids)
    except Exception as e:
        print(f"  !! income failed, skipping for now: {type(e).__name__}")
        return None

    col_for = {
        col.split(":", 1)[0].strip(): col for col in df.columns if col.startswith("v_")
    }

    # Pick the metric present for the most tracts.
    best_id, best_label = max(
        INCOME_METRICS, key=lambda m: df[col_for[m[0]]].notna().sum()
    )
    col = col_for[best_id]
    coverage = int(df[col].notna().sum())
    print(f"{name}: using '{best_label}' ({coverage} tracts covered)")

    # Decile 1..10 from the distribution of tracts that have a value.
    deciles = pd.qcut(df[col].rank(method="first"), 10, labels=range(1, 11))

    values = {}
    for (_, row), dec in zip(df.iterrows(), deciles):
        val = row[col]
        if pd.isna(val):
            continue
        values[str(row["GeoUID"])] = {"value": float(val), "decile": int(dec)}

    payload = {
        "name": name,
        "mode": "decile",
        "metric": best_label,
        "values": values,
    }
    (OUT_DIR / f"{slug}.json").write_text(json.dumps(payload))
    print(f"  -> {slug}.json ({len(values)} tracts)")
    return {"slug": slug, "name": name, "mode": "decile"}


if __name__ == "__main__":
    main()
