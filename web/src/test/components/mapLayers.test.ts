import { WebMercatorViewport } from "@deck.gl/core";
import { cellToBoundary, latLngToCell } from "h3-js";
import { describe, expect, it } from "vitest";
import { FRAME_MAX_ZOOM, TILT_PITCH, framePadding, initialView, type Insets } from "../../components/mapLayers";
import type { LngLat } from "../../util/area";
import { resolutionForZoom } from "../../util/viewportH3";

const CHACO: LngLat[] = [];
for (let lng = -66; lng <= -54; lng += 1) for (let lat = -30; lat <= -16; lat += 1) CHACO.push([lng, lat]);

function margins(centers: LngLat[], width: number, height: number, tilt: boolean, insets?: Insets) {
  const view = initialView(centers, width, height, tilt, insets);
  const viewport = new WebMercatorViewport({ width, height, ...view });
  const resolution = resolutionForZoom(Math.floor(view.zoom * 2) / 2);
  const cells = new Set(centers.map(([lng, lat]) => latLngToCell(lat, lng, resolution)));
  const points = [...cells].flatMap((cell) => cellToBoundary(cell).map(([lat, lng]) => viewport.project([lng, lat])));
  const xs = points.map((point) => point[0]!);
  const ys = points.map((point) => point[1]!);
  return {
    view,
    left: Math.min(...xs),
    right: width - Math.max(...xs),
    top: Math.min(...ys),
    bottom: height - Math.max(...ys),
  };
}

describe("initialView", () => {
  it("opens tilted with no rotation", () => {
    const { view } = margins(CHACO, 1200, 800, true);
    expect(view.bearing).toBe(0);
    expect(view.pitch).toBe(TILT_PITCH);
  });

  it("opens flat when no tilt is asked for", () => {
    expect(initialView(CHACO, 1200, 800, false).pitch).toBe(0);
  });

  it("keeps the drawn region symmetric on screen even when tilted", () => {
    const frame = margins(CHACO, 1200, 800, true);
    expect(Math.abs(frame.left - frame.right)).toBeLessThan(6);
    expect(Math.abs(frame.top - frame.bottom)).toBeLessThan(6);
    expect(Math.min(frame.left, frame.top)).toBeGreaterThanOrEqual(framePadding(1200, 800) - 3);
  });

  it("fits the whole region inside a phone-sized map", () => {
    const frame = margins(CHACO, 365, 437, true);
    expect(Math.min(frame.left, frame.right, frame.top, frame.bottom)).toBeGreaterThan(0);
  });

  it("keeps the region clear of the controls floating over the map", () => {
    const frame = margins(CHACO, 1000, 800, false, { top: 90, right: 0, bottom: 40, left: 0 });
    expect(frame.top).toBeGreaterThan(90);
    expect(frame.bottom).toBeGreaterThan(40);
    expect(Math.abs(frame.top - 90 - (frame.bottom - 40))).toBeLessThan(6);
  });

  it("shows the whole region instead of closing in on it", () => {
    const view = initialView(CHACO, 1200, 800);
    expect(view.zoom).toBeGreaterThan(3.5);
    expect(view.zoom).toBeLessThan(5.5);
  });

  it("never closes in past a panoramic zoom, even on one cell", () => {
    const view = initialView([[-60.5, -24.5]], 1200, 800);
    expect(view.zoom).toBeLessThanOrEqual(FRAME_MAX_ZOOM);
  });

  it("sizes the margin to the shorter side of the map", () => {
    expect(framePadding(1200, 800)).toBe(64);
    expect(framePadding(390, 400)).toBe(31);
  });

  it("keeps a phone map with controls above and below at the fine-enough r2 grid", () => {
    const view = initialView(CHACO, 365, 438, false, { top: 88, right: 0, bottom: 85, left: 0 });
    expect(resolutionForZoom(view.zoom)).toBeGreaterThanOrEqual(2);
  });
});
