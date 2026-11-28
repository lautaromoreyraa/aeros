import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calendarSource } from "../api/client";
import type { RegionData, Unit } from "../api/types";
import { cellCenters, type CellCenter } from "../util/geo";
import { parseMonth } from "../util/months";
import { panelCell, DETAIL_ZOOM } from "../util/parents";

export interface LoadedRegion extends RegionData {
  centers: CellCenter[];
  firstMonth: number;
  lastMonth: number;
  /** Set when the open place is one cell file, not the study region. */
  placeCell?: string | null;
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
  const [alertCell, setAlertCell] = useState<string | null>(null);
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
    const cell = panelCell(locality, alertCell);
    if (!cell) {
      setState({ status: "ready", data: { ...base, placeCell: null } });
      return;
    }
    let active = true;
    const place = calendarSource.loadCell?.(unit, cell) ?? Promise.resolve(null);
    place
      .then(async (loaded) => {
        if (!active) return;
        if (loaded) {
          const months = loaded.cells.months;
          setState({
            status: "ready",
            data: {
              ...loaded,
              centers: cellCenters(loaded.cells.cells.map((row) => row.cell)),
              firstMonth: parseMonth(months[0] ?? "") ?? 0,
              lastMonth: parseMonth(months[months.length - 1] ?? "") ?? 0,
            },
          });
          return;
        }
        // A missing alert file stays on the study region. Only a place on screen may fall back to its ring.
        if (!locality || locality.zoom < DETAIL_ZOOM || !calendarSource.loadRing) {
          setState({ status: "ready", data: { ...base, placeCell: null } });
          return;
        }
        const cells = await calendarSource.loadRing(unit, locality.lat, locality.lon);
        if (!active) return;
        setState({
          status: "ready",
          data: {
            ...base,
            placeCell: null,
            cells,
            centers: cellCenters(cells.cells.map((row) => row.cell)),
          },
        });
      })
      .catch(() => {
        if (active) setState({ status: "ready", data: base });
      });
    return () => {
      active = false;
    };
  }, [unit, locality, alertCell, overviewTick]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const showLocality = useCallback((next: Locality | null) => setLocality(next), []);
  const showAlert = useCallback((cell: string | null) => setAlertCell(cell), []);
  return useMemo(() => ({ state, retry, showLocality, showAlert }), [state, retry, showLocality, showAlert]);
}
