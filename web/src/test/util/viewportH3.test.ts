import { describe, expect, it } from "vitest";
import { cellToBoundary, cellToChildren, cellToLatLng, cellToParent, getResolution, latLngToCell } from "h3-js";
import { isLand } from "../../util/landMask";
import {
  GRID_CELLS,
  GRID_PAD,
  cullTotals,
  inBounds,
  paddedBounds,
  resolutionForZoom,
  SETTLED_PAD,
  LAND_SHARE,
  landShare,
  mostlyLand,
  rollupCells,
  rollupStrongest,
  rollupTotals,
  settleView,
  TILE_SIZE,
  viewBounds,
  viewportGrid,
} from "../../util/viewportH3";

describe("viewportH3", () => {
  it("adapts H3 resolution to zoom level", () => {
    expect(resolutionForZoom(1.5)).toBe(1);
    expect(resolutionForZoom(3.5)).toBe(2);
    expect(resolutionForZoom(4.5)).toBe(3);
    expect(resolutionForZoom(5.4)).toBe(4);
    expect(resolutionForZoom(2.2)).toBe(1);
    expect(resolutionForZoom(2.4)).toBe(2);
    expect(resolutionForZoom(7.2)).toBe(4);
  });

  it("picks the resolution whose hexagon stays between 22 and 85 pixels wide while there is a finer one", () => {
    const widthInPixels = (zoom: number) => {
      const res = resolutionForZoom(zoom);
      const boundary = cellToBoundary(latLngToCell(-25, -60, res));
      const xs = boundary.map(([, lng]) => ((lng + 180) / 360) * TILE_SIZE * 2 ** zoom);
      return Math.max(...xs) - Math.min(...xs);
    };
    for (let zoom = 1.5; zoom <= 6; zoom += 0.25) {
      expect(widthInPixels(zoom)).toBeGreaterThanOrEqual(22);
      expect(widthInPixels(zoom)).toBeLessThanOrEqual(85);
    }
  });

  it("rolls a set of cells up to the resolution on screen and keeps null as no selection", () => {
    const child = latLngToCell(-24.5, -60.5, 4);
    expect(rollupCells(null, 3)).toBeNull();
    expect([...rollupCells(new Set([child]), 2)!]).toEqual([cellToParent(child, 2)]);
    expect([...rollupCells(new Set([child]), 5)!]).toEqual([child]);
  });

  it("covers the whole viewport with the grid, as many cells west of the centre as east", () => {
    const bounds = paddedBounds(95, 60, 4.5, 1000, 700, GRID_PAD);
    const grid = viewportGrid(60, 95, 4.5, bounds, new Set(), GRID_CELLS);
    const west = grid.filter((cell) => cellToLatLng(cell)[1] < 95).length;
    const east = grid.length - west;
    expect(grid.length).toBeGreaterThan(200);
    expect(Math.abs(west - east) / grid.length).toBeLessThan(0.25);
    const lngs = grid.map((cell) => cellToLatLng(cell)[1]);
    expect(Math.min(...lngs)).toBeLessThan(bounds.west + (bounds.east - bounds.west) * 0.1);
    expect(Math.max(...lngs)).toBeGreaterThan(bounds.east - (bounds.east - bounds.west) * 0.1);
  });

  it("draws the world grid when the view spans every longitude", () => {
    const bounds = paddedBounds(0, 10, 1, 1600, 900, GRID_PAD);
    const grid = viewportGrid(10, 0, 1, bounds, new Set(), GRID_CELLS);
    const lngs = grid.map((cell) => cellToLatLng(cell)[1]);
    expect(Math.min(...lngs)).toBeLessThan(-100);
    expect(Math.max(...lngs)).toBeGreaterThan(100);
  });

  it("rolls up finer cells to coarser parent resolution", () => {
    const c1 = latLngToCell(-24.5, -60.5, 4);
    const c2 = latLngToCell(-24.51, -60.51, 4);
    const rolled = rollupTotals(
      [
        { cell: c1, harmonized: 10, stacked: 8 },
        { cell: c2, harmonized: 15, stacked: 12 },
      ],
      2,
    );
    expect(rolled).toHaveLength(1);
    expect(rolled[0]!.harmonized).toBe(25);
    expect(rolled[0]!.stacked).toBe(20);
  });

  it("culls cells outside viewport bounds and caps count", () => {
    const inside = latLngToCell(-24.5, -60.5, 3);
    const outside = latLngToCell(40.0, 15.0, 3);
    const bounds = paddedBounds(-60.5, -24.5, 5, 1000, 800, 0.1);
    expect(inBounds(-60.5, -24.5, bounds)).toBe(true);
    expect(inBounds(15.0, 40.0, bounds)).toBe(false);
    const culled = cullTotals(
      [
        { cell: inside, harmonized: 5, stacked: 4 },
        { cell: outside, harmonized: 99, stacked: 80 },
      ],
      bounds,
    );
    expect(culled.map((c) => c.cell)).toEqual([inside]);
  });

  it("builds a bounded viewport H3 grid excluding occupied cells", () => {
    const bounds = paddedBounds(0, 20, 4, 800, 600, 0.1);
    const center = latLngToCell(20, 0, resolutionForZoom(4));
    const grid = viewportGrid(20, 0, 4, bounds, new Set([center]), 50);
    expect(grid.length).toBeGreaterThan(0);
    expect(grid.length).toBeLessThanOrEqual(50);
    expect(grid).not.toContain(center);
    for (const cell of grid) {
      const [lat, lon] = cellToLatLng(cell);
      expect(isLand(lat, lon)).toBe(true);
    }
  });

  it("omits ocean and polar cells from the viewport H3 grid", () => {
    expect(isLand(-25, -60)).toBe(true);
    expect(isLand(40, -4)).toBe(true);
    expect(isLand(36, 138)).toBe(true);
    expect(isLand(0, -140)).toBe(false);
    expect(isLand(-25, -30)).toBe(false);
    expect(isLand(-75, 0)).toBe(false);

    const pacificBounds = paddedBounds(-140, 0, 5, 800, 600, 0.1);
    expect(viewportGrid(0, -140, 5, pacificBounds, new Set(), 50)).toEqual([]);
  });

  it("keeps the settled view while a pan stays inside one step", () => {
    const start = settleView(-60.5, -24.5, 5.2, 1000);
    expect(settleView(-60.55, -24.48, 5.3, 1000)).toEqual(start);
    expect(settleView(-60.5, -24.5, 5.2, 1000).zoom).toBe(5);
  });

  it("moves the settled view once the pan crosses a step or the zoom a half level", () => {
    const start = settleView(-60.5, -24.5, 5.2, 1000);
    expect(settleView(-48, -24.5, 5.2, 1000).longitude).not.toBe(start.longitude);
    expect(settleView(-60.5, -24.5, 5.6, 1000).zoom).toBe(5.5);
  });

  it("covers the real screen with the settled bounds", () => {
    const width = 1200;
    const height = 800;
    for (const [lon, lat, zoom] of [
      [-60.5, -24.5, 5.2],
      [14.3, 40.1, 4.9],
      [134.7, -24.2, 3.3],
      [-120.2, 37.4, 7.4],
      [21.1, -2.6, 1.7],
    ] as const) {
      const real = paddedBounds(lon, lat, zoom, width, height, 0);
      const settled = settleView(lon, lat, zoom, width);
      const covered = paddedBounds(settled.longitude, settled.latitude, settled.zoom, width, height, SETTLED_PAD);
      expect(covered.west).toBeLessThanOrEqual(real.west);
      expect(covered.east).toBeGreaterThanOrEqual(real.east);
      expect(covered.south).toBeLessThanOrEqual(real.south);
      expect(covered.north).toBeGreaterThanOrEqual(real.north);
    }
  });

  it("reaches further north than south when the camera is tilted, because the horizon shows more", () => {
    const flat = viewBounds(-60, -23, 4.5, 1000, 700, 0, 0);
    const tilted = viewBounds(-60, -23, 4.5, 1000, 700, 35, 0);
    expect(tilted.north - -23).toBeGreaterThan(flat.north - -23);
    expect(Math.abs(flat.north - -23 - (-23 - flat.south))).toBeLessThan(1);
  });

  it("never draws the background grid finer than the data it sits behind", () => {
    const bounds = viewBounds(-60, -23, 6, 1000, 700, 0, 0);
    const grid = viewportGrid(-23, -60, 6, bounds, new Set(), 4000, 3);
    expect(grid.length).toBeGreaterThan(0);
    expect(new Set(grid.map(getResolution))).toEqual(new Set([3]));
  });

  it("folds alerted cells into the cell on screen and keeps the strongest child's look", () => {
    const parent = latLngToCell(-24.5, -60.5, 3);
    const children = cellToChildren(parent, 4);
    const calm = children[0]!;
    const alerted = children[1]!;
    const folded = rollupStrongest<{ cell: string; emphasis: boolean }>(
      [
        { cell: calm, emphasis: false },
        { cell: alerted, emphasis: true },
      ],
      3,
      (item) => (item.emphasis ? 1 : 0),
    );
    expect(folded).toEqual([{ cell: parent, emphasis: true }]);
  });

  it("drops coastal cells that would hang mostly over the sea", () => {
    const offshore = latLngToCell(-38.6, -57.4, 2);
    expect(landShare(offshore)).toBeLessThan(LAND_SHARE);
    expect(mostlyLand(offshore)).toBe(false);
    expect(mostlyLand(latLngToCell(-24.5, -60.5, 2))).toBe(true);
  });
});
