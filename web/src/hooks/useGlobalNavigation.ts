import { useCallback, useState } from "react";
import type { GlobalPreset } from "../util/globalRegions";

export interface FlyTarget {
  longitude: number;
  latitude: number;
  zoom: number;
  key: number;
  fitsRegion?: boolean;
}

export interface ViewInfo {
  resolution: number;
  visibleCount: number;
}

export interface MapView extends ViewInfo {
  longitude: number;
  latitude: number;
  zoom: number;
}

export function nextViewInfo(previous: ViewInfo | null, view: ViewInfo): ViewInfo {
  return previous && previous.resolution === view.resolution && previous.visibleCount === view.visibleCount
    ? previous
    : { resolution: view.resolution, visibleCount: view.visibleCount };
}

export function useGlobalNavigation(initialPreset: string | null = "gran-chaco") {
  const [activePreset, setActivePreset] = useState<string | null>(initialPreset);
  const [flyTo, setFlyTo] = useState<FlyTarget | null>(null);
  const [viewInfo, setViewInfo] = useState<ViewInfo | null>(null);

  const focusOn = useCallback((longitude: number, latitude: number, zoom: number) => {
    setFlyTo((previous) => ({ longitude, latitude, zoom, key: (previous?.key ?? 0) + 1 }));
  }, []);

  const selectPreset = useCallback(
    (preset: GlobalPreset) => {
      setActivePreset(preset.id);
      if (preset.fitsRegion) {
        setFlyTo((previous) => ({
          longitude: preset.longitude,
          latitude: preset.latitude,
          zoom: preset.zoom,
          key: (previous?.key ?? 0) + 1,
          fitsRegion: true,
        }));
        return;
      }
      focusOn(preset.longitude, preset.latitude, preset.zoom);
    },
    [focusOn],
  );

  const onViewChange = useCallback((view: ViewInfo) => {
    setViewInfo((previous) => nextViewInfo(previous, view));
  }, []);

  return { activePreset, flyTo, viewInfo, selectPreset, focusOn, onViewChange };
}
