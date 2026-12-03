import { WebMercatorViewport, type MapViewState } from "@deck.gl/core";
import { TileLayer } from "@deck.gl/geo-layers";
import { BitmapLayer, PathLayer, PolygonLayer, ScatterplotLayer } from "@deck.gl/layers";
import { cellToBoundary, latLngToCell } from "h3-js";
import { boundsOf, boxToRing, type Area, type LngLat } from "../util/area";
import { resolutionForZoom } from "../util/viewportH3";


const ESRI = "https://services.arcgisonline.com/arcgis/rest/services";
const tiles = (service: string) => `${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`;
const STREET_CREDIT = "Esri, HERE, Garmin, © OpenStreetMap contributors";
export const BASEMAP = {
  light: {
    base: tiles("Canvas/World_Light_Gray_Base"),
    labels: tiles("Canvas/World_Light_Gray_Reference"),
    maxZoom: 16,
    attribution: `Basemap: ${STREET_CREDIT}`,
  },
  dark: {
    base: tiles("Canvas/World_Dark_Gray_Base"),
    labels: tiles("Canvas/World_Dark_Gray_Reference"),
    maxZoom: 16,
    tint: [178, 178, 178] as [number, number, number],
    labelTint: [226, 222, 214] as [number, number, number],
    attribution: `Basemap: ${STREET_CREDIT}`,
  },
  physical: {
    base: tiles("World_Physical_Map"),
    labels: tiles("Reference/World_Boundaries_and_Places"),
    maxZoom: 8,
    tint: [132, 134, 140] as [number, number, number],
    labelTint: [226, 222, 214] as [number, number, number],
    attribution: `Basemap: US National Park Service, Esri; borders and places: ${STREET_CREDIT}`,
  },
};
export type Basemap = keyof typeof BASEMAP;

export const SATELLITE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const SATELLITE_ATTRIBUTION = "Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community";

export function rasterLayer(id: string, url: string, parameters?: typeof ON_TOP, maxZoom = 16, tint?: [number, number, number]) {
  return new TileLayer<ImageBitmap>({
    id,
    data: url,
    minZoom: 0,
    maxZoom,
    tileSize: 256,
    renderSubLayers: (sub) => {
      const [min, max] = sub.tile.boundingBox;
      return new BitmapLayer({
        ...sub,
        data: undefined,
        image: sub.data,
        bounds: [min[0] ?? 0, min[1] ?? 0, max[0] ?? 0, max[1] ?? 0],
        ...(parameters && { parameters }),
        ...(tint && { tintColor: tint }),
      });
    },
  });
}

export const ON_TOP = { depthCompare: "always" } as const;

export const TILT_PITCH = 35;
export const FRAME_MAX_ZOOM = 6;
export const FRAME_MARGIN = 0.08;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

export function framePadding(width: number, height: number): number {
  return Math.round(Math.min(Math.max(width, 320), Math.max(height, 240)) * FRAME_MARGIN);
}

const TOP_OVERLAYS = ".map__controls, .global-nav__presets, .terrain__toolbar";
const BOTTOM_OVERLAYS = ".map__attribution, .map__legend";

export function overlayInsets(container: HTMLElement | null): Insets {
  const host = container?.parentElement;
  if (!container || !host) return NO_INSETS;
  const box = container.getBoundingClientRect();
  let top = 0;
  let bottom = 0;
  for (const element of host.querySelectorAll<HTMLElement>(TOP_OVERLAYS)) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0 && rect.top - box.top < box.height / 2) top = Math.max(top, rect.bottom - box.top);
  }
  for (const element of host.querySelectorAll<HTMLElement>(BOTTOM_OVERLAYS)) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom - box.top > box.height / 2) bottom = Math.max(bottom, box.bottom - rect.top);
  }
  return { top: Math.round(top), right: 0, bottom: Math.round(bottom), left: 0 };
}

const FRAME_MIN_RESOLUTION = 2;

function frameOutline(centers: LngLat[], zoom: number): LngLat[] {
  const resolution = Math.max(FRAME_MIN_RESOLUTION, resolutionForZoom(Math.floor(Math.max(0, zoom) * 2) / 2));
  const cells = new Set(centers.map(([lng, lat]) => latLngToCell(lat, lng, resolution)));
  return [...cells].flatMap((cell) => cellToBoundary(cell).map(([lat, lng]): LngLat => [lng, lat]));
}

export function initialView(
  centers: LngLat[],
  width: number,
  height: number,
  tilt = true,
  insets: Insets = NO_INSETS,
): MapViewState {
  const points = centers.length ? centers : ([[-61, -24]] as LngLat[]);
  const bounds = boundsOf(points);
  const safeWidth = Math.max(width, 320);
  const safeHeight = Math.max(height, 240);
  const pitch = tilt ? TILT_PITCH : 0;
  const freeWidth = Math.max(160, safeWidth - insets.left - insets.right);
  const freeHeight = Math.max(120, safeHeight - insets.top - insets.bottom);
  const margin = framePadding(freeWidth, freeHeight);
  const free = {
    left: insets.left + margin,
    top: insets.top + margin,
    right: safeWidth - insets.right - margin,
    bottom: safeHeight - insets.bottom - margin,
  };
  const flat = new WebMercatorViewport({ width: safeWidth, height: safeHeight });
  let { longitude, latitude, zoom } = flat.fitBounds(
    [
      [bounds.west, bounds.south],
      [bounds.east, bounds.north],
    ],
    { padding: { top: free.top, bottom: safeHeight - free.bottom, left: free.left, right: safeWidth - free.right } },
  );
  zoom = Math.min(zoom, FRAME_MAX_ZOOM);
  for (let pass = 0; pass < 4; pass += 1) {
    const outline = frameOutline(points, zoom);
    const project = (view: WebMercatorViewport) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const point of outline) {
        const [x, y] = view.project(point);
        xs.push(x ?? 0);
        ys.push(y ?? 0);
      }
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    };
    const tilted = new WebMercatorViewport({ width: safeWidth, height: safeHeight, longitude, latitude, zoom, pitch });
    const box = project(tilted);
    const scale = Math.max((box.x1 - box.x0) / (free.right - free.left), (box.y1 - box.y0) / (free.bottom - free.top));
    if (scale > 0 && Number.isFinite(scale)) zoom = Math.min(FRAME_MAX_ZOOM, zoom - Math.log2(scale));
    const rescaled = new WebMercatorViewport({ width: safeWidth, height: safeHeight, longitude, latitude, zoom, pitch });
    const moved = project(rescaled);
    const dx = (free.left + free.right) / 2 - (moved.x0 + moved.x1) / 2;
    const dy = (free.top + free.bottom) / 2 - (moved.y0 + moved.y1) / 2;
    const [nextLng, nextLat] = rescaled.unproject([safeWidth / 2 - dx, safeHeight / 2 - dy]);
    longitude = nextLng ?? longitude;
    latitude = nextLat ?? latitude;
  }
  return { longitude, latitude, zoom, pitch, bearing: 0 };
}

export function areaLayers(area: Area, draft: LngLat[], theme: "light" | "dark") {
  const areaRing = area.kind === "polygon" ? area.ring : area.kind === "box" ? boxToRing(area.box) : null;
  return [
    areaRing &&
      new PolygonLayer<LngLat[]>({
        id: "area",
        parameters: ON_TOP,
        data: [areaRing],
        getPolygon: (ring) => ring,
        filled: true,
        stroked: true,
        getFillColor: theme === "dark" ? [255, 255, 255, 18] : [0, 0, 0, 14],
        getLineColor: [249, 160, 63, 255],
        lineWidthMinPixels: 2,
      }),
    draft.length > 0 &&
      new PathLayer<LngLat[]>({
        id: "draft-path",
        parameters: ON_TOP,
        data: [draft],
        getPath: (path) => path,
        getColor: [249, 160, 63, 255],
        widthMinPixels: 2,
      }),
    draft.length > 0 &&
      new ScatterplotLayer<LngLat>({
        id: "draft-points",
        parameters: ON_TOP,
        data: draft,
        getPosition: (point) => point,
        getFillColor: [249, 160, 63, 255],
        getLineColor: [20, 16, 10, 255],
        stroked: true,
        radiusMinPixels: 5,
        lineWidthMinPixels: 1,
      }),
  ];
}
