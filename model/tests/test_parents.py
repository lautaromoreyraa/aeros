import json

import h3

from aeros.parents import PARENT_RESOLUTION, RING, split_cells, write_parents


def _cell(lat: float, lon: float) -> str:
    return h3.latlng_to_cell(lat, lon, 4)


def test_split_groups_cells_by_parent_and_the_sums_match(tmp_path):
    here = _cell(-25.3, -60.2)
    # Far enough that resolution 3 is a different parent.
    there = _cell(10.0, 20.0)
    assert h3.cell_to_parent(here, PARENT_RESOLUTION) != h3.cell_to_parent(there, PARENT_RESOLUTION)
    body = {
        "resolution": 4,
        "months": ["2024-01", "2024-02"],
        "columns": ["month_index", "harmonized", "variance", "stacked_raw"],
        "cells": [
            {"cell": here, "values": [[0, 2.5, 0.25, 3], [1, 1.0, 0.0, 1]]},
            {"cell": there, "values": [[0, 4.0, 1.0, 4]]},
        ],
    }

    tiles, index = split_cells(body, harmonized=True)

    assert index["parent_resolution"] == PARENT_RESOLUTION
    assert index["ring"] == RING
    assert index["harmonized"] is True
    assert {tile["parent"] for tile in tiles} == {item["parent"] for item in index["parents"]}
    assert sum(len(tile["cells"]) for tile in tiles) == 2
    here_parent = h3.cell_to_parent(here, PARENT_RESOLUTION)
    here_tile = next(tile for tile in tiles if tile["parent"] == here_parent)
    assert here_tile["harmonized"] is True
    assert here_tile["cells"][0]["cell"] == here
    # The index rollup is the sum of the children, so a region view needs no tile download.
    rolled = next(item for item in index["parents"] if item["parent"] == here_parent)
    assert rolled["values"] == [[0, 2.5, 0.25, 3], [1, 1.0, 0.0, 1]]
    assert abs(rolled["lat"] - (-25.3)) < 2
    assert abs(rolled["lon"] - (-60.2)) < 2

    out = write_parents(tiles, index, tmp_path)
    written = json.loads((out / "index.json").read_text())
    assert written["ring"] == RING
    assert (out / f"{here_parent}.json").exists()
    # A parent with no fire is not a file. Both of these have fire, so both exist.
    assert len(list(out.glob("*.json"))) == 3
