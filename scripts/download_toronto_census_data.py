"""Download census vectors for every census tract in the City of Toronto.

Vectors are supplied as command-line arguments; the data is fetched for all
census tracts within the Toronto census subdivision. One CSV is written per
vector, and each file is named after the vector's header (its description) so
the dataset is inferable from the filename. Each CSV carries the geographic
identifier/context columns plus that one vector.

Usage:
    python scripts/download_toronto_census_data.py v_CA21_554 [v_CA21_761 ...]
"""

import argparse
import re
from pathlib import Path

import pycancensus as pc

# City of Toronto census subdivision (CSD). Requesting it at the CT level
# returns every census tract in the city.
TORONTO_CSD = "3520005"

# Default output location: <repo>/public/data
DATA_DIR = Path(__file__).resolve().parent.parent / "public" / "data"

# Identifier/context columns kept alongside each vector (when present).
# GeoUID is the census-tract join key; Population/Dwellings/Households give
# denominators for rates and weighting.
CONTEXT_COLS = ["GeoUID", "Region Name", "Population", "Dwellings", "Households"]


def slugify(header: str) -> str:
    """Build a filename stem from a vector header like
    'v_CA21_554: Income statistics in 2020 ...' -> the description, slugified."""
    description = header.split(":", 1)[1] if ":" in header else header
    slug = re.sub(r"[^a-z0-9]+", "-", description.lower()).strip("-")
    return slug[:100] or "census-vector"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "vectors",
        nargs="+",
        help="One or more CensusMapper vector ids (e.g. v_CA21_554)",
    )
    parser.add_argument(
        "--dataset", default="CA21", help="Census dataset (default: CA21)"
    )
    parser.add_argument(
        "--out-dir",
        default=str(DATA_DIR),
        help=f"Output directory (default: {DATA_DIR})",
    )
    args = parser.parse_args()

    pc.set_api_key(
        "CensusMapper_fcc733de46be9855cdf361f2411e77f8",  # your CensusMapper API key
        install=True,  # save to ~/.pycancensus for future sessions
    )

    # Fetch every census tract in Toronto. No geometry: CSV output only.
    df = pc.get_census(
        dataset=args.dataset,
        regions={"CSD": [TORONTO_CSD]},
        vectors=args.vectors,
        level="CT",
    )

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    context = [c for c in CONTEXT_COLS if c in df.columns]
    vector_cols = [c for c in df.columns if c.startswith("v_")]

    for col in vector_cols:
        path = out_dir / f"{slugify(col)}.csv"
        df[context + [col]].to_csv(path, index=False)
        print(f"  {col} -> {path.name}")

    print(f"Wrote {len(vector_cols)} CSV(s) ({len(df)} census tracts) to {out_dir}")


if __name__ == "__main__":
    main()
