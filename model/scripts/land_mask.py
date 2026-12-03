from __future__ import annotations

import argparse
import base64
import json
import math
import re
from collections import defaultdict
from pathlib import Path

USAGE = (
    "Rasterise a land GeoJSON (Natural Earth ne_50m_land) into the half-degree bit mask "
    "that web/src/util/landMask.ts decodes. "
    "uv run python scripts/land_mask.py --land ne_50m_land.geojson "
    "--out ../web/src/util/landMask.ts"
)

WIDTH = 720
HEIGHT = 360
SUBSAMPLES = 4
LAND_SHARE = 0.5

Edge = tuple[float, float, float, float]


def rings(geometry: dict) -> list[list[list[float]]]:
    if geometry["type"] == "Polygon":
        return list(geometry["coordinates"])
    if geometry["type"] == "MultiPolygon":
        return [ring for polygon in geometry["coordinates"] for ring in polygon]
    return []


def edges_by_row(features: list[dict], rows: int) -> dict[int, list[Edge]]:
    step = 180 / rows
    buckets: dict[int, list[Edge]] = defaultdict(list)
    for feature in features:
        for ring in rings(feature["geometry"]):
            for (x0, y0), (x1, y1) in zip(ring, ring[1:], strict=False):
                if y0 == y1:
                    continue
                top = max(y0, y1)
                bottom = min(y0, y1)
                first = max(0, math.floor((90 - top) / step - 0.5))
                last = min(rows - 1, math.ceil((90 - bottom) / step - 0.5))
                for row in range(first, last + 1):
                    buckets[row].append((x0, y0, x1, y1))
    return buckets


def land_samples(features: list[dict]) -> list[bytearray]:
    rows = HEIGHT * SUBSAMPLES
    columns = WIDTH * SUBSAMPLES
    step = 180 / rows
    buckets = edges_by_row(features, rows)
    grid = [bytearray(columns) for _ in range(rows)]
    for row in range(rows):
        lat = 90 - (row + 0.5) * step
        crossings = sorted(
            x0 + (lat - y0) * (x1 - x0) / (y1 - y0)
            for x0, y0, x1, y1 in buckets.get(row, [])
            if (y0 <= lat) != (y1 <= lat)
        )
        for west, east in zip(crossings[::2], crossings[1::2], strict=False):
            first = max(0, math.ceil((west + 180) / 360 * columns - 0.5))
            last = min(columns - 1, math.floor((east + 180) / 360 * columns - 0.5))
            for column in range(first, last + 1):
                grid[row][column] = 1
    return grid


def pack(grid: list[bytearray]) -> bytes:
    bits = bytearray(WIDTH * HEIGHT // 8)
    needed = LAND_SHARE * SUBSAMPLES * SUBSAMPLES
    for y in range(HEIGHT):
        block = grid[y * SUBSAMPLES : (y + 1) * SUBSAMPLES]
        for x in range(WIDTH):
            land = sum(sum(line[x * SUBSAMPLES : (x + 1) * SUBSAMPLES]) for line in block)
            if land >= needed:
                index = y * WIDTH + x
                bits[index >> 3] |= 1 << (index & 7)
    return bytes(bits)


def main() -> None:
    parser = argparse.ArgumentParser(description=USAGE)
    parser.add_argument("--land", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    features = json.loads(args.land.read_text(encoding="utf-8"))["features"]
    encoded = base64.b64encode(pack(land_samples(features))).decode("ascii")
    source = args.out.read_text(encoding="utf-8")
    updated, count = re.subn(
        r'const MASK_B64 = "[^"]*";', f'const MASK_B64 = "{encoded}";', source
    )
    if count != 1:
        raise SystemExit(f"{args.out} has no MASK_B64 line to replace")
    args.out.write_text(updated, encoding="utf-8")
    print(f"{args.out}: {len(encoded)} base64 characters")


if __name__ == "__main__":
    main()
