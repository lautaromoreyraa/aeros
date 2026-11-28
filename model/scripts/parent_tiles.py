"""Cut the published study JSON into H3 parent tiles.

Reads each ``cells_monthly.json`` already on disk. Does not read the archive
and does not call S3. Writes ``parents/index.json`` and one file per parent
next to the source. A parent with no fire is not written.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from aeros.parents import split_cells, write_parents

ROOT = Path(__file__).resolve().parents[2] / "web" / "public" / "data"


def main() -> None:
    sources = sorted(ROOT.rglob("cells_monthly.json"))
    if not sources:
        raise SystemExit(f"no cells_monthly.json under {ROOT}")
    for path in sources:
        body = json.loads(path.read_text())
        tiles, index = split_cells(body, harmonized=True)
        _assert_sums(body, tiles)
        out = write_parents(tiles, index, path.parent / "parents")
        print(
            f"{path.relative_to(ROOT)} parents={len(tiles)} "
            f"index={ (out / 'index.json').stat().st_size } bytes",
            file=sys.stderr,
        )


def _assert_sums(body: dict, tiles: list[dict]) -> None:
    original = _total(body["cells"])
    cut = _total(cell for tile in tiles for cell in tile["cells"])
    if original != cut:
        raise SystemExit(f"parent sums {cut} != source sums {original}")


def _total(cells) -> tuple[float, int]:
    harmonized = 0.0
    stacked = 0
    for cell in cells:
        for _month, value, _variance, raw in cell["values"]:
            harmonized += float(value)
            stacked += int(raw)
    return round(harmonized, 3), stacked


if __name__ == "__main__":
    main()
