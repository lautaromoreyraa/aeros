import io
import json
import zipfile
from collections import Counter

import h3

from aeros.global_density import _count_csv, count_zip, payload


def test_count_csv_keeps_vegetation_and_bins_to_one_cell():
    cell = h3.latlng_to_cell(-23.0, -61.0, 2)
    same = h3.cell_to_latlng(cell)
    other = h3.cell_to_latlng(h3.latlng_to_cell(48.0, 2.0, 2))
    text = (
        "latitude,longitude,brightness,type\n"
        f"{same[0]},{same[1]},300,0\n"
        f"{same[0]},{same[1]},310,0\n"
        f"{other[0]},{other[1]},320,2\n"
        "not,a,row,0\n"
    )
    counts: Counter[str] = Counter()
    _count_csv(io.BytesIO(text.encode()), 2, counts)
    assert counts == Counter({cell: 2})


def test_count_zip_reads_each_csv(tmp_path):
    cell = h3.latlng_to_cell(10.0, 20.0, 2)
    lat, lon = h3.cell_to_latlng(cell)
    archive = tmp_path / "modis_2025_all_countries.zip"
    with zipfile.ZipFile(archive, "w") as zipped:
        zipped.writestr("modis/2025/", "")
        zipped.writestr(
            "modis/2025/modis_2025_Example.csv",
            f"latitude,longitude,type\n{lat},{lon},0\n{lat},{lon},1\n",
        )
    assert count_zip(archive, 2) == Counter({cell: 1})


def test_payload_is_raw_counts_sorted_by_hotspots():
    busy = h3.latlng_to_cell(0.0, 10.0, 2)
    quiet = h3.latlng_to_cell(40.0, -80.0, 2)
    body = payload(Counter({quiet: 3, busy: 9}), product="modis", year=2025, resolution=2)
    assert body["harmonized"] is False
    assert body["vegetation_only"] is True
    assert body["detections"] == 12
    assert [row["n"] for row in body["cells"]] == [9, 3]
    assert body["cells"][0]["cell"] == busy
    text = json.dumps(body)
    assert "latitude,longitude" not in text
