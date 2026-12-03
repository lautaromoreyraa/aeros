import { describe, expect, it } from "vitest";
import { latLngToCell } from "h3-js";
import type { CellsMonthly } from "../../api/types";
import type { LoadedRegion } from "../../hooks/useRegion";
import { mapSource } from "../../util/mapSource";

const months = ["2024-01", "2024-02"];
const regionCells = [latLngToCell(-24, -61, 3), latLngToCell(-20, -58, 3)];
const place = latLngToCell(-24, -61, 4);

function cells(ids: string[]): CellsMonthly {
  return { resolution: 3, months, columns: ["harmonized", "stacked"], cells: ids.map((cell) => ({ cell, values: [] })) } as unknown as CellsMonthly;
}

const centers = regionCells.map((cell, index) => ({ cell, center: [index, index] as [number, number] }));
const overview = { cells: cells(regionCells), centers, firstMonth: 10, lastMonth: 11 };

function region(extra: Partial<LoadedRegion>): LoadedRegion {
  return { cells: overview.cells, centers, firstMonth: 10, lastMonth: 11, overview, ...extra } as LoadedRegion;
}

describe("mapSource", () => {
  it("draws the region it was given and frames the study region", () => {
    const source = mapSource(region({}));
    expect(source.cells).toBe(overview.cells);
    expect(source.frame).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(source.marker).toBeNull();
  });

  it("keeps the whole study region on the map when one place is open, and marks that place", () => {
    const one = cells([place]);
    const source = mapSource(
      region({ cells: one, centers: [{ cell: place, center: [9, 9] }], firstMonth: 5, lastMonth: 6, placeCell: place }),
    );
    expect(source.cells).toBe(overview.cells);
    expect(source.firstMonth).toBe(10);
    expect(source.frame).toHaveLength(2);
    expect(source.marker).toBe(place);
  });

  it("keeps the loaded ring on the map while the visitor explores close up", () => {
    const ring = cells([place]);
    const source = mapSource(region({ cells: ring, placeCell: null }));
    expect(source.cells).toBe(ring);
    expect(source.frame).toHaveLength(2);
  });
});
