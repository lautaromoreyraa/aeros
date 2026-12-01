"""Build world parent tiles from the local MODIS zips.

Same parent key as the study cut: H3 resolution 3, children at resolution 4,
one JSON per parent. Counts are raw vegetation hotspots. VIIRS is not read,
so the same fire is not counted twice. The archive stays on disk. This does
not call S3.

    uv run python scripts/world_parents.py \
      --zips ../data/raw/firms-global/modis_*_all_countries.zip \
      --out ../web/public/data/world/h3
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
import zipfile
from pathlib import Path

import h3

from aeros.parents import PARENT_RESOLUTION, RING, write_parents

CELL_RESOLUTION = 4


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zips", type=Path, nargs="+", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--db", type=Path, default=None)
    args = parser.parse_args()
    db_path = args.db or args.out / "_counts.sqlite"
    args.out.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(db_path)
    connection.execute(
        "CREATE TABLE IF NOT EXISTS counts (parent TEXT, cell TEXT, month TEXT, n INTEGER, "
        "PRIMARY KEY (parent, cell, month))"
    )
    for path in args.zips:
        print(f"counting {path.name}", file=sys.stderr)
        _count_zip(path, connection)
        connection.commit()
    _emit(connection, args.out)
    connection.close()


def _count_zip(path: Path, connection: sqlite3.Connection) -> None:
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        for index, name in enumerate(names, start=1):
            with archive.open(name) as raw:
                _count_csv(raw, connection)
            if index == 1 or index % 40 == 0 or index == len(names):
                print(f"  {path.name} {index}/{len(names)}", file=sys.stderr)


def _count_csv(raw, connection: sqlite3.Connection) -> None:
    header = raw.readline()
    if not header:
        return
    names = header.decode("utf-8", "replace").strip().split(",")
    try:
        lat_i = names.index("latitude")
        lon_i = names.index("longitude")
        date_i = names.index("acq_date")
    except ValueError:
        return
    type_i = names.index("type") if "type" in names else None
    rows = []
    for line in raw:
        if not line or line.startswith(b"latitude"):
            continue
        parts = line.split(b",")
        if type_i is not None:
            kind = parts[type_i].strip() if type_i < len(parts) else b"0"
            if kind not in (b"0", b""):
                continue
        try:
            lat = float(parts[lat_i])
            lon = float(parts[lon_i])
            month = parts[date_i].decode().strip()[:7]
        except (IndexError, ValueError, UnicodeError):
            continue
        if len(month) != 7:
            continue
        cell = h3.latlng_to_cell(lat, lon, CELL_RESOLUTION)
        parent = h3.cell_to_parent(cell, PARENT_RESOLUTION)
        rows.append((parent, cell, month, 1))
        if len(rows) >= 50_000:
            _flush(connection, rows)
            rows.clear()
    _flush(connection, rows)


def _flush(connection: sqlite3.Connection, rows: list[tuple]) -> None:
    connection.executemany(
        "INSERT INTO counts (parent, cell, month, n) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(parent, cell, month) DO UPDATE SET n = n + excluded.n",
        rows,
    )


def _emit(connection: sqlite3.Connection, out: Path) -> None:
    months = [
        row[0] for row in connection.execute("SELECT DISTINCT month FROM counts ORDER BY month")
    ]
    month_index = {month: index for index, month in enumerate(months)}
    parents = [
        row[0]
        for row in connection.execute("SELECT DISTINCT parent FROM counts ORDER BY parent")
    ]
    tiles = []
    index_parents = []
    for parent in parents:
        grouped: dict[str, list[list]] = {}
        total = 0
        for cell, month, count in connection.execute(
            "SELECT cell, month, n FROM counts WHERE parent = ? ORDER BY cell, month",
            (parent,),
        ):
            grouped.setdefault(cell, []).append([month_index[month], count, 0, count])
            total += count
        cells = [{"cell": cell, "values": values} for cell, values in grouped.items()]
        lat, lon = h3.cell_to_latlng(parent)
        tiles.append(
            {
                "parent": parent,
                "parent_resolution": PARENT_RESOLUTION,
                "resolution": CELL_RESOLUTION,
                "harmonized": False,
                "months": months,
                "columns": ["month_index", "harmonized", "variance", "stacked_raw"],
                "cells": cells,
            }
        )
        index_parents.append(
            {
                "parent": parent,
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "cells": len(cells),
                "total": total,
            }
        )
    index = {
        "parent_resolution": PARENT_RESOLUTION,
        "resolution": CELL_RESOLUTION,
        "ring": RING,
        "harmonized": False,
        "product": "modis",
        "vegetation_only": True,
        "months": months,
        "columns": ["month_index", "harmonized", "variance", "stacked_raw"],
        "parents": index_parents,
    }
    write_parents(tiles, index, out)
    print(f"wrote {out} parents={len(tiles)} months={len(months)}", file=sys.stderr)


if __name__ == "__main__":
    main()
