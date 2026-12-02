import { gridDisk, latLngToCell } from "h3-js";
import type { CellsMonthly } from "../api/types";

/** Resolution 3 is about 100 km across. The ring of 3 is about 300 km. */
export const PARENT_RESOLUTION = 3;
export const PARENT_RING = 3;
/** From here the map asks for the town cell. Farther out it asks for a coarser cell. */
export const DETAIL_ZOOM = 6.5;
/** Below this zoom the cell on screen is the country cell, not a province. */
export const COUNTRY_ZOOM = 4.5;

export interface ParentRollup {
  parent: string;
  lat: number;
  lon: number;
  cells: number;
  values?: CellsMonthly["cells"][number]["values"];
}

export interface ParentIndex {
  parent_resolution: number;
  resolution: number;
  ring: number;
  harmonized: boolean;
  months: string[];
  columns: string[];
  parents: ParentRollup[];
}

export interface ParentTile {
  parent: string;
  parent_resolution: number;
  resolution: number;
  harmonized: boolean;
  months: string[];
  columns: string[];
  cells: CellsMonthly["cells"];
}

/**
 * The cell under the place on screen. Country, province and town are three
 * resolutions of that same point. A neighbor is not included.
 */
export function placeResolution(zoom: number): number {
  if (zoom < COUNTRY_ZOOM) return 2;
  if (zoom < DETAIL_ZOOM) return 3;
  return 4;
}

export function cellOnScreen(lat: number, lon: number, zoom: number): string {
  return latLngToCell(lat, lon, placeResolution(zoom));
}

/**
 * The one cell to fetch. A place on screen wins. Otherwise the alerting cell
 * id, exactly, never a neighbor. No place and no alert means no panel file.
 */
export function panelCell(
  locality: { lat: number; lon: number; zoom: number } | null,
  alertCell: string | null,
): string | null {
  if (locality) return cellOnScreen(locality.lat, locality.lon, locality.zoom);
  return alertCell;
}

/** Parents covering the place on screen. The center parent is always included. */
export function parentsInRing(lat: number, lon: number, resolution = PARENT_RESOLUTION, ring = PARENT_RING): string[] {
  return gridDisk(latLngToCell(lat, lon, resolution), ring);
}

/** Region view: one hex per parent, values already summed. No child download. */
export function cellsFromParents(index: ParentIndex): CellsMonthly {
  return {
    resolution: index.parent_resolution,
    months: index.months,
    columns: index.columns,
    cells: index.parents
      .filter((parent) => parent.values && parent.values.length > 0)
      .map((parent) => ({ cell: parent.parent, values: parent.values ?? [] })),
  };
}

/** Locality view: children of the tiles that were fetched, and nothing outside them. */
export function cellsFromTiles(index: ParentIndex, tiles: readonly ParentTile[]): CellsMonthly {
  return {
    resolution: index.resolution,
    months: index.months,
    columns: index.columns,
    cells: tiles.flatMap((tile) => tile.cells),
  };
}
