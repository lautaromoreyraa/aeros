"""One JSON file for the cell a dashboard panel has on screen.

The calendar, the terrain and the early warning read this shape. The number
they chart is the harmonized series, never the stacked raw count. A cell that
is not requested is not in the file.
"""

from __future__ import annotations

import math

import numpy as np
import pandas as pd

from aeros import burn_calendar, features, grid, pipeline, reference

COLUMNS = ["month_index", "harmonized", "variance", "stacked_raw"]
PLATFORMS = ("TERRA", "AQUA", "SNPP", "NOAA20", "NOAA21")
REFERENCE = ("SNPP", "NOAA20", "NOAA21")


def counts_to_frame(rows: pd.DataFrame, weekly: pd.DataFrame) -> pd.DataFrame:
    """Cell-week features from aggregated counts. VIIRS is not added into MODIS.

    `rows` are one platform per cell-week. Neighbor counts use only the cells
    present in `rows`, so the caller includes the ring it wants counted.
    `weekly` is the planet total per platform, used to tell an outage from a
    quiet cell.
    """
    if rows.empty:
        raise ValueError("no counts")
    work = rows.copy()
    work["week"] = pd.to_datetime(work["week"])
    pieces = []
    for platform in PLATFORMS:
        sub = work[work["platform"] == platform]
        if sub.empty:
            continue
        prefix = platform.lower()
        block = sub.groupby(["cell", "week"], as_index=False).agg(
            n=("n", "sum"),
            day_n=("day_n", "sum"),
            night_n=("night_n", "sum"),
            frp_sum=("frp_sum", "sum"),
            frp_max=("frp_max", "max"),
            scan_sum=("scan_sum", "sum"),
        )
        renamed = {
            "n": f"{prefix}_n" if platform in ("TERRA", "AQUA") else f"{prefix}_ref_n",
            "day_n": f"{prefix}_day_n",
            "night_n": f"{prefix}_night_n",
            "frp_max": f"{prefix}_frp_max",
        }
        block = block.rename(columns=renamed)
        count_col = renamed["n"]
        block[f"{prefix}_frp_mean"] = block["frp_sum"] / block[count_col].clip(lower=1)
        block[f"{prefix}_scan_mean"] = block["scan_sum"] / block[count_col].clip(lower=1)
        pieces.append(block.drop(columns=["frp_sum", "scan_sum"]))
    frame = pieces[0]
    for extra in pieces[1:]:
        frame = frame.merge(extra, on=["cell", "week"], how="outer")
    count_cols = [column for column in frame.columns if column.endswith("_n")]
    frame[count_cols] = frame[count_cols].fillna(0.0)
    for platform in ("TERRA", "AQUA"):
        prefix = platform.lower()
        for column in (
            f"{prefix}_n",
            f"{prefix}_day_n",
            f"{prefix}_night_n",
            f"{prefix}_frp_mean",
            f"{prefix}_frp_max",
            f"{prefix}_scan_mean",
        ):
            if column not in frame:
                frame[column] = 0.0
        frame[f"{prefix}_neighbors_n"] = features._neighbor_counts(frame, f"{prefix}_n")
    for platform in REFERENCE:
        column = f"{platform.lower()}_ref_n"
        if column not in frame:
            frame[column] = 0.0
    stacked = [
        f"{name.lower()}_n" if name in ("TERRA", "AQUA") else f"{name.lower()}_ref_n"
        for name in PLATFORMS
    ]
    frame["stacked_n"] = frame[stacked].sum(axis=1)
    day_of_year = frame["week"].dt.day_of_year + 3
    frame["season_sin"] = np.sin(2 * np.pi * day_of_year / 365.25)
    frame["season_cos"] = np.cos(2 * np.pi * day_of_year / 365.25)
    frame["month"] = grid.week_month(frame["week"])
    frame["year"] = frame["week"].dt.year
    frame["terra_on"] = features.operating(frame, "TERRA")
    frame["aqua_on"] = features.operating(frame, "AQUA")
    return _chain(frame, weekly)


def _chain(frame: pd.DataFrame, weekly: pd.DataFrame) -> pd.DataFrame:
    totals = {
        (pd.Timestamp(week), platform): float(count)
        for week, platform, count in weekly[["week", "platform", "n"]].itertuples(
            index=False, name=None
        )
    }
    original = reference.platform_gaps

    def gaps(body: pd.DataFrame, platform: str) -> pd.Series:
        ref = body["week"].map(lambda week: totals.get((pd.Timestamp(week), platform), 0.0))
        modis = body["week"].map(
            lambda week: totals.get((pd.Timestamp(week), "TERRA"), 0.0)
            + totals.get((pd.Timestamp(week), "AQUA"), 0.0)
        )
        on = features.operating(body, platform)
        return (ref == 0) & (modis >= reference.GAP_MIN_MODIS) & on

    reference.platform_gaps = gaps
    try:
        return reference.chain(frame, REFERENCE)
    finally:
        reference.platform_gaps = original


def cell_payload(harmonized: pd.DataFrame, cell: str, *, model: str) -> dict:
    """The panel file for `cell`. Rows of other cells are not included."""
    rows = harmonized[harmonized["cell"] == cell]
    if rows.empty:
        raise ValueError(f"no harmonized rows for {cell}")
    monthly = pipeline._cells_monthly(rows, _resolution(cell))
    match = next(item for item in monthly["cells"] if item["cell"] == cell)
    calendar = burn_calendar.monthly(rows, cells=[cell])
    expected = burn_calendar.critical_period(calendar).get("median_by_month")
    return {
        "cell": cell,
        "resolution": monthly["resolution"],
        "harmonized": True,
        "unit": "hotspots",
        "model": model,
        "months": monthly["months"],
        "columns": list(monthly["columns"]),
        "values": match["values"],
        "calendar": pipeline._calendar_records(calendar),
        "expected_by_month": expected,
    }


def _resolution(cell: str) -> int:
    import h3

    try:
        if h3.is_valid_cell(cell):
            return h3.get_resolution(cell)
    except (TypeError, ValueError):
        pass
    return 4


def json_ready(value):
    """JSON numbers, with NaN written as null."""
    if isinstance(value, (np.floating, np.integer)):
        value = value.item()
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    if isinstance(value, dict):
        return {key: json_ready(item) for key, item in value.items()}
    if isinstance(value, list):
        return [json_ready(item) for item in value]
    return value
