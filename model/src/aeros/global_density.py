"""Coarse global hotspot counts from local FIRMS country zips.

The web draws this JSON. It never reads the multi-gigabyte archive, and this
module never calls S3. Counts are raw vegetation hotspots (FIRMS ``type`` 0),
not the harmonized model used for Gran Chaco.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import BinaryIO

import h3

# Resolution 2 is about 160 km on a side: a globe overview, not the study map.
DEFAULT_RESOLUTION = 2


def count_zip(path: Path, resolution: int = DEFAULT_RESOLUTION) -> Counter[str]:
    """Vegetation hotspot counts per H3 cell inside one FIRMS ``.zip``."""
    import sys
    import zipfile

    counts: Counter[str] = Counter()
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        for index, name in enumerate(names, start=1):
            with archive.open(name) as raw:
                _count_csv(raw, resolution, counts)
            if index == 1 or index % 40 == 0 or index == len(names):
                print(f"{path.name} {index}/{len(names)} cells={len(counts)}", file=sys.stderr)
    return counts


def _count_csv(raw: BinaryIO, resolution: int, counts: Counter[str]) -> None:
    header = raw.readline()
    if not header:
        return
    names = header.decode("utf-8", "replace").strip().split(",")
    try:
        lat_i = names.index("latitude")
        lon_i = names.index("longitude")
    except ValueError:
        return
    type_i = names.index("type") if "type" in names else None
    fast = lat_i == 0 and lon_i == 1 and (type_i is None or type_i == len(names) - 1)
    for line in raw:
        if not line or line.startswith(b"latitude"):
            continue
        if fast and type_i is not None:
            cut = line.rfind(b",")
            kind = line[cut + 1 :].strip() if cut >= 0 else b""
            if kind not in (b"0", b""):
                continue
            end = line.find(b",")
            mid = line.find(b",", end + 1)
            if end < 0 or mid < 0:
                continue
            try:
                lat = float(line[:end])
                lon = float(line[end + 1 : mid])
            except ValueError:
                continue
        else:
            parts = line.split(b",")
            if type_i is not None:
                kind = parts[type_i].strip() if type_i < len(parts) else b"0"
                if kind not in (b"0", b""):
                    continue
            try:
                lat = float(parts[lat_i])
                lon = float(parts[lon_i])
            except (IndexError, ValueError):
                continue
        counts[h3.latlng_to_cell(lat, lon, resolution)] += 1


def payload(
    counts: Counter[str],
    *,
    product: str,
    year: int,
    resolution: int,
) -> dict:
    """JSON the globe fetches. Cell centres are included so the browser needs no H3 library."""
    cells = []
    for cell, n in counts.items():
        lat, lon = h3.cell_to_latlng(cell)
        cells.append({"cell": cell, "lat": round(lat, 4), "lon": round(lon, 4), "n": n})
    cells.sort(key=lambda row: (-row["n"], row["cell"]))
    return {
        "product": product,
        "year": year,
        "resolution": resolution,
        "unit": "firms_hotspots",
        "vegetation_only": True,
        "harmonized": False,
        "detections": sum(counts.values()),
        "cells": cells,
    }


def write_payload(body: dict, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(body, separators=(",", ":")))
