import type { CellsMonthly } from "../api/types";
import type { LngLat } from "./area";

export interface MapSource {
  cells: CellsMonthly;
  firstMonth: number;
  lastMonth: number;
  frame: LngLat[];
  marker: string | null;
}

export interface MapRegion {
  cells: CellsMonthly;
  firstMonth: number;
  lastMonth: number;
  placeCell?: string | null;
  overview: {
    cells: CellsMonthly;
    centers: { center: LngLat }[];
    firstMonth: number;
    lastMonth: number;
  };
}

export function mapSource(region: MapRegion): MapSource {
  const { overview } = region;
  const frame = overview.centers.map((cell) => cell.center);
  if (!region.placeCell) {
    return { cells: region.cells, firstMonth: region.firstMonth, lastMonth: region.lastMonth, frame, marker: null };
  }
  return {
    cells: overview.cells,
    firstMonth: overview.firstMonth,
    lastMonth: overview.lastMonth,
    frame,
    marker: region.placeCell,
  };
}
