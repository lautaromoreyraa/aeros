import { cellToBoundary, cellToLatLng, cellToParent, getResolution, gridDisk, latLngToCell } from "h3-js";
import type { CellTotal } from "./aggregation";
import type { BoundingBox, LngLat } from "./area";
import { isLand } from "./landMask";

const centerCache = new Map<string, LngLat>();

export function cachedCellCenter(cell: string): LngLat {
  let center = centerCache.get(cell);
  if (!center) {
    const [lat, lng] = cellToLatLng(cell);
    center = [lng, lat];
    if (centerCache.size > 15000) centerCache.clear();
    centerCache.set(cell, center);
  }
  return center;
}

export function resolutionForZoom(zoom: number): number {
  if (zoom < 2.8) return 1;
  if (zoom < 4.5) return 2;
  if (zoom < 6.5) return 3;
  return 4;
}

export function paddedBounds(
  longitude: number,
  latitude: number,
  zoom: number,
  width: number,
  height: number,
  padFactor = 0.25,
): BoundingBox {
  const safeWidth = Math.max(width, 320);
  const safeHeight = Math.max(height, 240);
  const scale = 256 * Math.pow(2, Math.max(0, zoom));
  const lngSpan = (safeWidth / scale) * 360 * (1 + padFactor * 2);
  const cosLat = Math.max(0.2, Math.cos((latitude * Math.PI) / 180));
  const latSpan = ((safeHeight / scale) * 360 * cosLat) * (1 + padFactor * 2);
  return {
    west: Math.max(-180, longitude - lngSpan / 2),
    east: Math.min(180, longitude + lngSpan / 2),
    south: Math.max(-85, latitude - latSpan / 2),
    north: Math.min(85, latitude + latSpan / 2),
  };
}

export interface SettledView {
  longitude: number;
  latitude: number;
  zoom: number;
}

const ZOOM_STEP = 0.5;
const STEPS_PER_VIEW = 6;
export const SETTLED_PAD = 0.4;

export function settleView(longitude: number, latitude: number, zoom: number, width: number): SettledView {
  const settledZoom = Math.floor(Math.max(0, zoom) / ZOOM_STEP) * ZOOM_STEP;
  const span = (Math.max(width, 320) / (256 * Math.pow(2, settledZoom))) * 360;
  const step = span / STEPS_PER_VIEW;
  const snap = (value: number) => Math.round(value / step) * step;
  return {
    longitude: snap(longitude),
    latitude: Math.max(-85, Math.min(85, snap(latitude))),
    zoom: settledZoom,
  };
}

export function inBounds(lng: number, lat: number, bounds: BoundingBox): boolean {
  if (lat < bounds.south || lat > bounds.north) return false;
  if (bounds.west <= bounds.east) return lng >= bounds.west && lng <= bounds.east;
  return lng >= bounds.west || lng <= bounds.east;
}

export function rollupTotals(totals: readonly CellTotal[], targetResolution: number): CellTotal[] {
  if (totals.length === 0) return [];
  const sampleRes = getResolution(totals[0]!.cell);
  if (sampleRes <= targetResolution) return totals as CellTotal[];
  const grouped = new Map<string, CellTotal>();
  for (const item of totals) {
    const parent = getResolution(item.cell) > targetResolution ? cellToParent(item.cell, targetResolution) : item.cell;
    const existing = grouped.get(parent);
    if (existing) {
      existing.harmonized += item.harmonized;
      existing.stacked += item.stacked;
    } else {
      grouped.set(parent, { cell: parent, harmonized: item.harmonized, stacked: item.stacked });
    }
  }
  return [...grouped.values()];
}

export function cullTotals(totals: readonly CellTotal[], bounds: BoundingBox, maxCells = 650): CellTotal[] {
  const visible: CellTotal[] = [];
  for (const item of totals) {
    const [lng, lat] = cachedCellCenter(item.cell);
    if (inBounds(lng, lat, bounds)) visible.push(item);
  }
  if (visible.length <= maxCells) return visible;
  return visible.sort((a, b) => b.harmonized - a.harmonized).slice(0, maxCells);
}

const RING_FOR_RES: Record<number, number> = {
  1: 6,
  2: 8,
  3: 10,
  4: 12,
};

function crossesAntimeridian(cell: string): boolean {
  const vertices = cellToBoundary(cell);
  let minLng = 180;
  let maxLng = -180;
  for (const [, lng] of vertices) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return maxLng - minLng > 180;
}

export function viewportGrid(
  lat: number,
  lon: number,
  zoom: number,
  bounds: BoundingBox,
  occupied: ReadonlySet<string>,
  maxCells = 280,
): string[] {
  const res = resolutionForZoom(zoom);
  const clampedLat = Math.max(-84, Math.min(84, lat));
  const centerCell = latLngToCell(clampedLat, lon, res);
  const ring = RING_FOR_RES[res] ?? 6;
  const candidates = gridDisk(centerCell, ring);
  const result: string[] = [];
  for (const cell of candidates) {
    if (occupied.has(cell)) continue;
    const [lng, cellLat] = cachedCellCenter(cell);
    if (!inBounds(lng, cellLat, bounds)) continue;
    if (!isLand(cellLat, lng)) continue;
    if (Math.abs(lng) > 170 && crossesAntimeridian(cell)) continue;
    result.push(cell);
    if (result.length >= maxCells) break;
  }
  return result;
}
