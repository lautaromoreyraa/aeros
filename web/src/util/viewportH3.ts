import { WebMercatorViewport } from "@deck.gl/core";
import { cellToBoundary, cellToLatLng, cellToParent, getResolution, polygonToCells } from "h3-js";
import type { CellTotal } from "./aggregation";
import type { BoundingBox, LngLat } from "./area";
import { isLand } from "./landMask";

const centerCache = new Map<string, LngLat>();

export function cachedCellCenter(cell: string): LngLat {
  let center = centerCache.get(cell);
  if (!center) {
    const [lat, lng] = cellToLatLng(cell);
    center = [lng, lat];
    if (centerCache.size > 50000) centerCache.clear();
    centerCache.set(cell, center);
  }
  return center;
}

export function resolutionForZoom(zoom: number): number {
  if (zoom < 2.65) return 1;
  if (zoom < 4) return 2;
  if (zoom < 5.4) return 3;
  return 4;
}

export const GRID_PAD = 0.15;
export const TILE_SIZE = 512;
export const GRID_CELLS = 16000;
export const MAX_MAP_ZOOM = 8;

export function viewBounds(
  longitude: number,
  latitude: number,
  zoom: number,
  width: number,
  height: number,
  pitch: number,
  padFactor: number,
): BoundingBox {
  const viewport = new WebMercatorViewport({
    width: Math.max(width, 320),
    height: Math.max(height, 240),
    longitude,
    latitude,
    zoom,
    pitch,
  });
  const [west, south, east, north] = viewport.getBounds() as [number, number, number, number];
  const padLng = (east - west) * padFactor;
  const padLat = (north - south) * padFactor;
  return {
    west: Math.max(-180, west - padLng),
    east: Math.min(180, east + padLng),
    south: Math.max(-85, south - padLat),
    north: Math.min(85, north + padLat),
  };
}

export function rollupCells(cells: ReadonlySet<string> | null, resolution: number): ReadonlySet<string> | null {
  if (!cells) return null;
  const rolled = new Set<string>();
  for (const cell of cells) rolled.add(getResolution(cell) > resolution ? cellToParent(cell, resolution) : cell);
  return rolled;
}

export const LAND_SHARE = 0.6;
const landCache = new Map<string, boolean>();

export function landShare(cell: string): number {
  const [lat, lng] = cellToLatLng(cell);
  const boundary = cellToBoundary(cell);
  const samples: [number, number][] = [[lat, lng]];
  for (const [vertexLat, vertexLng] of boundary) {
    const vertexLon = Math.abs(vertexLng - lng) > 180 ? vertexLng - 360 * Math.sign(vertexLng - lng) : vertexLng;
    samples.push([lat + (vertexLat - lat) * 0.9, lng + (vertexLon - lng) * 0.9]);
    samples.push([lat + (vertexLat - lat) * 0.5, lng + (vertexLon - lng) * 0.5]);
  }
  return samples.filter(([sampleLat, sampleLng]) => isLand(sampleLat, sampleLng)).length / samples.length;
}

export function mostlyLand(cell: string): boolean {
  let land = landCache.get(cell);
  if (land === undefined) {
    land = landShare(cell) >= LAND_SHARE;
    if (landCache.size > 50000) landCache.clear();
    landCache.set(cell, land);
  }
  return land;
}

export function rollupStrongest<T extends { cell: string }>(
  items: readonly T[],
  resolution: number,
  strength: (item: T) => number,
): T[] {
  const strongest = new Map<string, T>();
  for (const item of items) {
    const parent = getResolution(item.cell) > resolution ? cellToParent(item.cell, resolution) : item.cell;
    const held = strongest.get(parent);
    if (!held || strength(item) > strength(held)) strongest.set(parent, { ...item, cell: parent });
  }
  return [...strongest.values()];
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
  const scale = TILE_SIZE * Math.pow(2, Math.max(0, zoom));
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
  const span = (Math.max(width, 320) / (TILE_SIZE * Math.pow(2, settledZoom))) * 360;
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
  maxResolution = 15,
): string[] {
  const res = Math.min(resolutionForZoom(zoom), maxResolution);
  const south = Math.max(-84, bounds.south);
  const north = Math.min(84, bounds.north);
  if (south >= north || bounds.east <= bounds.west) return [];
  const span = bounds.east - bounds.west;
  const strips = Math.max(1, Math.ceil(span / 90));
  const candidates = new Set<string>();
  for (let index = 0; index < strips; index += 1) {
    const west = bounds.west + (span * index) / strips;
    const east = bounds.west + (span * (index + 1)) / strips;
    const strip = [
      [south, west],
      [south, east],
      [north, east],
      [north, west],
    ];
    for (const cell of polygonToCells(strip, res)) candidates.add(cell);
  }
  const centerLat = Math.max(-84, Math.min(84, lat));
  const result: { cell: string; distance: number }[] = [];
  for (const cell of candidates) {
    if (occupied.has(cell)) continue;
    const [lng, cellLat] = cachedCellCenter(cell);
    if (!mostlyLand(cell)) continue;
    if (Math.abs(lng) > 170 && crossesAntimeridian(cell)) continue;
    result.push({ cell, distance: (lng - lon) ** 2 + (cellLat - centerLat) ** 2 });
  }
  if (result.length > maxCells) result.sort((a, b) => a.distance - b.distance);
  return result.slice(0, maxCells).map((entry) => entry.cell);
}
