"""Cut a cells_monthly file into H3 parent tiles.

A parent is resolution 3, about 100 km across. The web fetches that parent
and the ring of k=3 (about 300 km) for a locality. The region view reads the
index rollup and does not download the children. A parent with no rows is not
written. The children are the cells the model already published: this module
does not refit anything.
"""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

import h3

# Resolution 3 is about 100 km across. k=3 at that resolution is about 300 km.
PARENT_RESOLUTION = 3
RING = 3
COLUMNS = ["month_index", "harmonized", "variance", "stacked_raw"]


def split_cells(body: dict, *, harmonized: bool) -> tuple[list[dict], dict]:
    """Group `cells_monthly` rows by their resolution-3 parent.

    The index rollup sums each parent's children, so a zoomed-out map can draw
    the parent without fetching the tile. Sums of the tiles equal sums of the
    input. Cells with no values are omitted.
    """
    resolution = int(body["resolution"])
    if resolution <= PARENT_RESOLUTION:
        raise ValueError(f"cells are resolution {resolution}, parents need a finer grid")
    months = list(body["months"])
    columns = list(body.get("columns") or COLUMNS)
    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in body["cells"]:
        values = [list(item) for item in row.get("values") or []]
        if not values:
            continue
        parent = h3.cell_to_parent(row["cell"], PARENT_RESOLUTION)
        grouped[parent].append({"cell": row["cell"], "values": values})

    tiles = []
    parents = []
    for parent in sorted(grouped):
        cells = sorted(grouped[parent], key=lambda item: item["cell"])
        lat, lon = h3.cell_to_latlng(parent)
        rollup = _sum_values(cells)
        tiles.append(
            {
                "parent": parent,
                "parent_resolution": PARENT_RESOLUTION,
                "resolution": resolution,
                "harmonized": harmonized,
                "months": months,
                "columns": columns,
                "cells": cells,
            }
        )
        parents.append(
            {
                "parent": parent,
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "cells": len(cells),
                "values": rollup,
            }
        )
    index = {
        "parent_resolution": PARENT_RESOLUTION,
        "resolution": resolution,
        "ring": RING,
        "harmonized": harmonized,
        "months": months,
        "columns": columns,
        "parents": parents,
    }
    return tiles, index


def write_parents(tiles: list[dict], index: dict, out: Path) -> Path:
    """Write `index.json` and one `<parent>.json` per tile. Returns `out`."""
    out.mkdir(parents=True, exist_ok=True)
    for tile in tiles:
        path = out / f"{tile['parent']}.json"
        path.write_text(json.dumps(tile, separators=(",", ":")))
    (out / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    return out


def _sum_values(cells: list[dict]) -> list[list]:
    totals: dict[int, list[float]] = {}
    for cell in cells:
        for month_index, harmonized, variance, stacked in cell["values"]:
            slot = totals.setdefault(int(month_index), [int(month_index), 0.0, 0.0, 0])
            slot[1] += float(harmonized)
            slot[2] += float(variance)
            slot[3] += int(stacked)
    rows = []
    for month_index in sorted(totals):
        _, harmonized, variance, stacked = totals[month_index]
        rows.append([month_index, round(harmonized, 3), round(variance, 3), int(stacked)])
    return rows
