import { cellToParent, latLngToCell } from "h3-js";
import { describe, expect, it } from "vitest";
import { PARENT_RESOLUTION, cellOnScreen, cellsFromParents, panelCell, parentsInRing, placeResolution } from "../../util/parents";

describe("parent ring", () => {
  it("keeps the place and drops a parent far outside 300 km", () => {
    const lat = -25.3;
    const lon = -60.2;
    const ring = parentsInRing(lat, lon);
    const here = latLngToCell(lat, lon, PARENT_RESOLUTION);
    const away = latLngToCell(10, 20, PARENT_RESOLUTION);
    expect(ring).toContain(here);
    expect(ring).not.toContain(away);
    expect(cellToParent(latLngToCell(lat, lon, 4), PARENT_RESOLUTION)).toBe(here);
  });

  it("draws the region from parent rollups, not from child ids", () => {
    const cells = cellsFromParents({
      parent_resolution: 3,
      resolution: 4,
      ring: 3,
      harmonized: true,
      months: ["2024-01"],
      columns: ["month_index", "harmonized", "variance", "stacked_raw"],
      parents: [
        { parent: "parent-a", lat: -25, lon: -60, cells: 2, values: [[0, 3, 0.5, 4]] },
        { parent: "parent-b", lat: -24, lon: -59, cells: 0 },
      ],
    });
    expect(cells.resolution).toBe(3);
    expect(cells.cells.map((cell) => cell.cell)).toEqual(["parent-a"]);
  });
});

describe("cell on screen", () => {
  it("picks the country, province, or town cell and no other", () => {
    const lat = -25.3;
    const lon = -60.2;
    expect(placeResolution(3)).toBe(2);
    expect(placeResolution(5)).toBe(3);
    expect(placeResolution(7)).toBe(4);
    expect(cellOnScreen(lat, lon, 7)).toBe(latLngToCell(lat, lon, 4));
    expect(cellOnScreen(lat, lon, 5)).not.toBe(cellOnScreen(10, 20, 5));
  });

  it("loads the alerting cell id, not a neighbor, when the screen has no place", () => {
    const alert = latLngToCell(-25.3, -60.2, 4);
    const neighbor = latLngToCell(-25.3, -59.5, 4);
    expect(panelCell(null, alert)).toBe(alert);
    expect(panelCell(null, alert)).not.toBe(neighbor);
    expect(panelCell({ lat: 10, lon: 20, zoom: 7 }, alert)).toBe(cellOnScreen(10, 20, 7));
    expect(panelCell({ lat: 10, lon: 20, zoom: 7 }, alert)).not.toBe(alert);
    expect(panelCell(null, null)).toBeNull();
  });
});
