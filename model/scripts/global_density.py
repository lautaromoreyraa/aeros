"""Bin local FIRMS global zips into one coarse JSON file for the globe.

Reads ``data/raw/firms-global`` on disk. Does not download, list, or upload
S3. The site serves only the JSON this writes.

    uv run python scripts/global_density.py \\
        --zip ../data/raw/firms-global/modis_2025_all_countries.zip \\
        --product modis --year 2025 \\
        --out ../web/public/data/global/modis_2025.json
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

from aeros.global_density import DEFAULT_RESOLUTION, count_zip, payload, write_payload


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, action="append", required=True, dest="zips")
    parser.add_argument("--product", required=True)
    parser.add_argument("--year", type=int, required=True)
    parser.add_argument("--resolution", type=int, default=DEFAULT_RESOLUTION)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    counts: Counter[str] = Counter()
    for path in args.zips:
        print(f"counting {path.name}", file=sys.stderr)
        counts.update(count_zip(path, args.resolution))
    body = payload(
        counts, product=args.product, year=args.year, resolution=args.resolution
    )
    write_payload(body, args.out)
    print(
        f"wrote {args.out} cells={len(body['cells'])} detections={body['detections']}",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
