import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calendarSource } from "../api/client";
import type { RegionData, Unit } from "../api/types";
import { cellCenters, type CellCenter } from "../util/geo";
import { parseMonth } from "../util/months";
import { DETAIL_ZOOM } from "../util/parents";

export interface LoadedRegion extends RegionData {
  centers: CellCenter[];
  firstMonth: number;
  lastMonth: number;
}

type State =
  | { status: "loading"; data: LoadedRegion | null }
  | { status: "error"; message: string; data: LoadedRegion | null }
  | { status: "ready"; data: LoadedRegion };

/**
 * The region dataset of a unit. Switching units keeps the previous dataset on
 * screen until the new one arrives, so the explorer (and the area drawn in it)
 * is not torn down by the toggle.
 */
export interface Locality {
  lat: number;
  lon: number;
  zoom: number;
}

export function useRegion(unit: Unit) {
  const [state, setState] = useState<State>({ status: "loading", data: null });
  const [attempt, setAttempt] = useState(0);
  const [locality, setLocality] = useState<Locality | null>(null);
  const [overviewTick, setOverviewTick] = useState(0);
  const overview = useRef<LoadedRegion | null>(null);

  useEffect(() => {
    let active = true;
    overview.current = null;
    setLocality(null);
    setState((previous) => ({ status: "loading", data: previous.data }));
    calendarSource
      .loadRegion(unit)
      .then((region) => {
        if (!active) return;
        const months = region.cells.months;
        const loaded = {
          ...region,
          centers: cellCenters(region.cells.cells.map((cell) => cell.cell)),
          firstMonth: parseMonth(months[0] ?? "") ?? 0,
          lastMonth: parseMonth(months[months.length - 1] ?? "") ?? 0,
        };
        overview.current = loaded;
        setOverviewTick((value) => value + 1);
        setState({ status: "ready", data: loaded });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : String(error);
        setState((previous) => ({ status: "error", message, data: previous.data }));
      });
    return () => {
      active = false;
    };
  }, [unit, attempt]);

  useEffect(() => {
    const base = overview.current;
    if (!base) return;
    const close = locality !== null && locality.zoom >= DETAIL_ZOOM;
    if (!close || !calendarSource.loadRing) {
      setState({ status: "ready", data: base });
      return;
    }
    let active = true;
    calendarSource
      .loadRing(unit, locality.lat, locality.lon)
      .then((cells) => {
        if (!active) return;
        setState({
          status: "ready",
          data: {
            ...base,
            cells,
            centers: cellCenters(cells.cells.map((cell) => cell.cell)),
          },
        });
      })
      .catch(() => {
        if (active) setState({ status: "ready", data: base });
      });
    return () => {
      active = false;
    };
  }, [unit, locality, overviewTick]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const showLocality = useCallback((next: Locality | null) => setLocality(next), []);
  return useMemo(() => ({ state, retry, showLocality }), [state, retry, showLocality]);
}
