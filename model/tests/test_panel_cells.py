"""The JSON one dashboard cell reads. A raw count is not this file."""

import h3
import pandas as pd

from aeros.panel_cells import cell_payload, counts_to_frame


def test_cell_payload_is_the_panel_contract_and_not_a_raw_count():
    week = pd.Timestamp("2024-01-04")
    frame = pd.DataFrame(
        {
            "cell": ["here", "here"],
            "week": [week, week + pd.Timedelta(days=7)],
            "month": [pd.Timestamp("2024-01-01"), pd.Timestamp("2024-01-01")],
            "harmonized_n": [4.0, 6.0],
            "harmonized_var": [1.0, 1.0],
            "harmonized_shared_sd": [0.0, 0.0],
            "stacked_n": [9.0, 9.0],
            "harmonized_source": ["observed", "observed"],
            "terra_n": [2.0, 2.0],
            "aqua_n": [1.0, 1.0],
        }
    )

    payload = cell_payload(frame, "here", model="boosted_offset")

    assert payload["harmonized"] is True
    assert payload["cell"] == "here"
    assert payload["columns"] == ["month_index", "harmonized", "variance", "stacked_raw"]
    assert payload["values"] == [[0, 10.0, 2.0, 18]]
    assert payload["calendar"][0]["harmonized"] == 10.0
    assert payload["calendar"][0]["stacked_raw"] == 18
    # The panel number is the harmonized sum, not the stacked raw count.
    assert payload["values"][0][1] != payload["values"][0][3]


def test_viirs_is_not_added_into_the_modis_count():
    cell = h3.latlng_to_cell(-25.3, -60.2, 4)
    rows = pd.DataFrame(
        [
            _count(cell, "TERRA", 2),
            _count(cell, "SNPP", 5),
        ]
    )
    weekly = pd.DataFrame(
        [
            {"week": "2018-01-01", "platform": "TERRA", "n": 100},
            {"week": "2018-01-01", "platform": "AQUA", "n": 40},
            {"week": "2018-01-01", "platform": "SNPP", "n": 80},
        ]
    )
    frame = counts_to_frame(rows, weekly)
    assert frame.loc[0, "terra_n"] == 2
    assert frame.loc[0, "snpp_ref_n"] == 5
    assert frame.loc[0, "terra_n"] + frame.loc[0, "snpp_ref_n"] != frame.loc[0, "terra_n"]


def _count(cell: str, platform: str, n: int) -> dict:
    return {
        "cell": cell,
        "week": "2018-01-01",
        "platform": platform,
        "n": n,
        "day_n": 1,
        "night_n": 0,
        "frp_sum": 10.0,
        "frp_max": 8.0,
        "scan_sum": 2.0,
    }
