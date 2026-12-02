import { useMemo } from "react";
import { GRID_PAD, SETTLED_PAD, resolutionForZoom, settleView, viewBounds } from "../util/viewportH3";

export function useSettledViewport(
  longitude: number,
  latitude: number,
  zoom: number,
  width: number,
  height: number,
  pitch = 0,
) {
  const settled = settleView(longitude, latitude, zoom, width);
  const bounds = useMemo(
    () => viewBounds(settled.longitude, settled.latitude, settled.zoom, width, height, pitch, SETTLED_PAD),
    [settled.longitude, settled.latitude, settled.zoom, width, height, pitch],
  );
  const gridBounds = useMemo(
    () => viewBounds(settled.longitude, settled.latitude, settled.zoom, width, height, pitch, GRID_PAD),
    [settled.longitude, settled.latitude, settled.zoom, width, height, pitch],
  );
  return {
    longitude: settled.longitude,
    latitude: settled.latitude,
    zoom: settled.zoom,
    resolution: resolutionForZoom(settled.zoom),
    bounds,
    gridBounds,
  };
}
