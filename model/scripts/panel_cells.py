"""Build the JSON the calendar, terrain and early warning read, one cell at a time.

The local FIRMS zips are the input. They are not uploaded. VIIRS is not added
on top of MODIS. A cell file is written only after the existing harmonizer has
an expected value for that cell. A raw count is never labeled harmonized.

    uv run python scripts/panel_cells.py \
      --zips ../data/raw/firms-global/*_all_countries.zip \
      --out ../web/public/data/panels \
      --db /tmp/opencode/panel-cells.sqlite
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import zipfile
from datetime import date, timedelta
from pathlib import Path

import h3
import pandas as pd

from aeros import harmonize, validation
from aeros.panel_cells import cell_payload, counts_to_frame, json_ready
from aeros.sensors import SATELLITE_CODES

CELL_RESOLUTION = 4
SAMPLE_CELLS = 1500
SPLIT_YEAR = 2019


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zips", type=Path, nargs="+", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--db", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(args.db, timeout=120)
    connection.execute("PRAGMA busy_timeout = 120000")
    connection.execute("PRAGMA journal_mode = WAL")
    _prepare(connection)
    _drop_partial_snpp_2018(connection)
    for path in args.zips:
        if _done(connection, path.name):
            print(f"skip {path.name}", file=sys.stderr)
            continue
        print(f"counting {path.name}", file=sys.stderr)
        _count_zip(path, connection)
        connection.execute("INSERT INTO done (name) VALUES (?)", (path.name,))
        connection.commit()
    translator_name, translator = _fit(connection)
    _emit(connection, args.out, translator_name, translator)
    connection.close()
    print(f"wrote {args.out} model={translator_name}", file=sys.stderr)


def _prepare(connection: sqlite3.Connection) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS counts (
            cell TEXT NOT NULL,
            week TEXT NOT NULL,
            platform TEXT NOT NULL,
            n INTEGER NOT NULL,
            day_n INTEGER NOT NULL,
            night_n INTEGER NOT NULL,
            frp_sum REAL NOT NULL,
            frp_max REAL NOT NULL,
            scan_sum REAL NOT NULL,
            PRIMARY KEY (cell, week, platform)
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS weekly (
            week TEXT NOT NULL,
            platform TEXT NOT NULL,
            n INTEGER NOT NULL,
            PRIMARY KEY (week, platform)
        )
        """
    )
    connection.execute("CREATE TABLE IF NOT EXISTS done (name TEXT PRIMARY KEY)")
    connection.execute(
        "CREATE TABLE IF NOT EXISTS seen "
        "(zip TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (zip, name))"
    )


def _done(connection: sqlite3.Connection, name: str) -> bool:
    row = connection.execute("SELECT 1 FROM done WHERE name = ?", (name,)).fetchone()
    return row is not None


def _drop_partial_snpp_2018(connection: sqlite3.Connection) -> None:
    """The 2018 Suomi NPP zip stopped mid-commit. Those rows have no file mark.

    Later resumes record each file in `seen`, so this delete runs only once.
    """
    zip_name = "viirs-snpp_2018_all_countries.zip"
    if _done(connection, zip_name):
        return
    marked = connection.execute("SELECT 1 FROM seen WHERE zip = ? LIMIT 1", (zip_name,)).fetchone()
    if marked is not None:
        return
    deleted = connection.execute(
        "DELETE FROM counts WHERE platform = 'SNPP' "
        "AND week >= '2018-01-01' AND week < '2019-01-01'"
    ).rowcount
    connection.commit()
    if deleted:
        print(f"dropped partial SNPP 2018 rows={deleted}", file=sys.stderr)


def _count_zip(path: Path, connection: sqlite3.Connection) -> None:
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        seen = {
            row[0]
            for row in connection.execute("SELECT name FROM seen WHERE zip = ?", (path.name,))
        }
        for index, name in enumerate(names, start=1):
            if name in seen:
                continue
            with archive.open(name) as raw:
                _count_csv(raw, connection)
            connection.execute("INSERT INTO seen (zip, name) VALUES (?, ?)", (path.name, name))
            connection.commit()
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
        sat_i = names.index("satellite")
    except ValueError:
        return
    type_i = names.index("type") if "type" in names else None
    day_i = names.index("daynight") if "daynight" in names else None
    frp_i = names.index("frp") if "frp" in names else None
    scan_i = names.index("scan") if "scan" in names else None
    batch: dict[tuple[str, str, str], list[float]] = {}
    weekly: dict[tuple[str, str], int] = {}
    for line in raw:
        if not line or line.startswith(b"latitude"):
            continue
        parts = line.split(b",")
        if type_i is not None and type_i < len(parts):
            kind = parts[type_i].strip()
            if kind not in (b"0", b""):
                continue
        try:
            lat = float(parts[lat_i])
            lon = float(parts[lon_i])
            week = _monday(parts[date_i].decode())
        except (ValueError, IndexError):
            continue
        platform = SATELLITE_CODES.get(parts[sat_i].decode().strip())
        if platform is None or week is None:
            continue
        cell = h3.latlng_to_cell(lat, lon, CELL_RESOLUTION)
        day = night = 0
        if day_i is not None and day_i < len(parts) and parts[day_i].strip() == b"N":
            night = 1
        else:
            day = 1
        frp = _float(parts, frp_i)
        scan = _float(parts, scan_i)
        key = (cell, week, platform)
        slot = batch.get(key)
        if slot is None:
            batch[key] = [1, day, night, frp, frp, scan]
        else:
            slot[0] += 1
            slot[1] += day
            slot[2] += night
            slot[3] += frp
            if frp > slot[4]:
                slot[4] = frp
            slot[5] += scan
        weekly[(week, platform)] = weekly.get((week, platform), 0) + 1
        if len(batch) >= 20000:
            _flush(connection, batch, weekly)
            batch.clear()
            weekly.clear()
    _flush(connection, batch, weekly)


def _flush(connection: sqlite3.Connection, batch: dict, weekly: dict) -> None:
    if batch:
        connection.executemany(
            """
            INSERT INTO counts (cell, week, platform, n, day_n, night_n, frp_sum, frp_max, scan_sum)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (cell, week, platform) DO UPDATE SET
                n = n + excluded.n,
                day_n = day_n + excluded.day_n,
                night_n = night_n + excluded.night_n,
                frp_sum = frp_sum + excluded.frp_sum,
                frp_max = max(frp_max, excluded.frp_max),
                scan_sum = scan_sum + excluded.scan_sum
            """,
            [
                (
                    cell, week, platform,
                    int(slot[0]), int(slot[1]), int(slot[2]),
                    slot[3], slot[4], slot[5],
                )
                for (cell, week, platform), slot in batch.items()
            ],
        )
    if weekly:
        connection.executemany(
            """
            INSERT INTO weekly (week, platform, n) VALUES (?, ?, ?)
            ON CONFLICT (week, platform) DO UPDATE SET n = n + excluded.n
            """,
            [(week, platform, count) for (week, platform), count in weekly.items()],
        )


def _fit(connection: sqlite3.Connection):
    connection.execute("DELETE FROM weekly")
    connection.execute(
        "INSERT INTO weekly (week, platform, n) "
        "SELECT week, platform, sum(n) FROM counts GROUP BY week, platform"
    )
    connection.commit()
    cells = [
        row[0]
        for row in connection.execute(
            """
            SELECT cell FROM counts WHERE platform = 'SNPP' AND n > 0
            INTERSECT
            SELECT cell FROM counts WHERE platform = 'TERRA' AND n > 0
            ORDER BY cell
            LIMIT ?
            """,
            (SAMPLE_CELLS,),
        )
    ]
    if not cells:
        raise SystemExit("no cell has both MODIS and Suomi NPP, so there is nothing to harmonize")
    wanted = _with_neighbors(cells)
    rows, weekly = _load(connection, wanted)
    frame = counts_to_frame(rows, weekly)
    report, fitted = validation.evaluate(frame, split_year=SPLIT_YEAR)
    print(f"translator {report.winner} sample_cells={len(cells)}", file=sys.stderr)
    return report.winner, fitted[report.winner]


def _emit(connection: sqlite3.Connection, out: Path, model: str, translator) -> None:
    cells = [row[0] for row in connection.execute("SELECT DISTINCT cell FROM counts")]
    weekly = pd.read_sql_query("SELECT week, platform, n FROM weekly", connection)
    parents: dict[str, list[str]] = {}
    for cell in cells:
        parents.setdefault(h3.cell_to_parent(cell, 3), []).append(cell)
    written = 0
    for parent, children in parents.items():
        rows, _ = _load(connection, _with_neighbors(children))
        if rows.empty:
            continue
        frame = counts_to_frame(rows, weekly)
        harmonized = harmonize.harmonize_panel(frame, translator)
        for cell in children:
            if cell not in set(harmonized["cell"]):
                continue
            _write(out / f"{cell}.json", cell_payload(harmonized, cell, model=model))
            written += 1
        rolled = harmonized[harmonized["cell"].isin(children)].copy()
        if rolled.empty:
            continue
        rolled["cell"] = parent
        _write(out / f"{parent}.json", cell_payload(rolled, parent, model=model))
        written += 1
        if written % 200 == 0:
            print(f"  cells={written}", file=sys.stderr)
    _emit_countries(connection, out, model, translator, weekly)
    print(f"cells={written}", file=sys.stderr)


def _emit_countries(connection, out: Path, model: str, translator, weekly: pd.DataFrame) -> None:
    cells = [row[0] for row in connection.execute("SELECT DISTINCT cell FROM counts")]
    groups: dict[str, list[str]] = {}
    for cell in cells:
        groups.setdefault(h3.cell_to_parent(cell, 2), []).append(cell)
    for country, children in groups.items():
        rows, _ = _load(connection, children)
        if rows.empty:
            continue
        frame = counts_to_frame(rows, weekly)
        harmonized = harmonize.harmonize_panel(frame, translator)
        harmonized = harmonized.copy()
        harmonized["cell"] = country
        _write(out / f"{country}.json", cell_payload(harmonized, country, model=model))


def _load(connection: sqlite3.Connection, cells: list[str]) -> tuple[pd.DataFrame, pd.DataFrame]:
    if not cells:
        return pd.DataFrame(), pd.DataFrame()
    placeholders = ",".join("?" for _ in cells)
    rows = pd.read_sql_query(
        f"""
        SELECT cell, week, platform, n, day_n, night_n, frp_sum, frp_max, scan_sum
        FROM counts WHERE cell IN ({placeholders})
        """,
        connection,
        params=cells,
    )
    weekly = pd.read_sql_query("SELECT week, platform, n FROM weekly", connection)
    return rows, weekly


def _with_neighbors(cells: list[str]) -> list[str]:
    found = set(cells)
    for cell in cells:
        found.update(h3.grid_disk(cell, 1))
    return sorted(found)


def _write(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(json_ready(payload), separators=(",", ":")))


def _monday(text: str) -> str | None:
    try:
        day = date.fromisoformat(text)
    except ValueError:
        return None
    monday = day - timedelta(days=day.weekday())
    return monday.isoformat()


def _float(parts: list[bytes], index: int | None) -> float:
    if index is None or index >= len(parts):
        return 0.0
    try:
        return float(parts[index])
    except ValueError:
        return 0.0


if __name__ == "__main__":
    main()
