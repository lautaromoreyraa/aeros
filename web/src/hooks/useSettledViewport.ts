import { useMemo } from "react";
import { SETTLED_PAD, paddedBounds, resolutionForZoom, settleView } from "../util/viewportH3";

export function useSettledViewport(longitude: number, latitude: number, zoom: number, width: number, height: number) {
  const settled = settleView(longitude, latitude, zoom, width);
  const bounds = useMemo(
    () => paddedBounds(settled.longitude, settled.latitude, settled.zoom, width, height, SETTLED_PAD),
    [settled.longitude, settled.latitude, settled.zoom, width, height],
  );
  return {
    longitude: settled.longitude,
    latitude: settled.latitude,
    zoom: settled.zoom,
    resolution: resolutionForZoom(settled.zoom),
    bounds,
  };
}
