import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { FlyToInterpolator, WebMercatorViewport, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { PathLayer } from "@deck.gl/layers";
import { cellToBoundary, cellToLatLng, cellToParent, getResolution } from "h3-js";
import type { Unit } from "../api/types";
import type { Locality } from "../hooks/useRegion";
import { DETAIL_ZOOM } from "../util/parents";
import type { FlyTarget, MapView } from "../hooks/useGlobalNavigation";
import { useSettledViewport } from "../hooks/useSettledViewport";
import { useI18n } from "../i18n/I18nContext";
import type { CellTotal } from "../util/aggregation";
import { boundsOf, type Area, type LngLat } from "../util/area";
import { EMBER, type Rgb, sampleRamp, sqrtScale } from "../util/colorRamp";
import { cellAlpha, columnScale } from "../util/columns";
import { formatCount, unitLabel } from "../util/format";
import { focusPadding, leaderEnd, type Point } from "../util/mapFocus";
import { GRID_CELLS, MAX_MAP_ZOOM, cullTotals, resolutionForZoom, rollupCells, rollupTotals, viewportGrid } from "../util/viewportH3";
import type { WindField } from "../util/wind";
import { WindParticles } from "./WindParticles";
import { BASEMAP, ON_TOP, TILT_PITCH, areaLayers, initialView, overlayInsets, rasterLayer, type Basemap } from "./mapLayers";

export interface MapFocus {
  cells: string[];
  anchor: string | null;
}

const FOCUS_MAX_ZOOM = 9.5;
const LABELS_ON_TOP_ZOOM = 6.5;
const ELEVATION = 60000;
type LngLat3 = [number, number, number];
const MARKER_STROKES: { id: string; width: number; color: [number, number, number, number] }[] = [
  { id: "halo", width: 5, color: [12, 10, 8, 230] },
  { id: "line", width: 2, color: [255, 255, 255, 255] },
];

interface Props {
  totals: CellTotal[];
  selected: ReadonlySet<string> | null;
  centers: LngLat[];
  showRaw: boolean;
  unit: Unit;
  area: Area;
  drawing: boolean;
  draft: LngLat[];
  onAddVertex: (point: LngLat) => void;
  theme: "light" | "dark";
  reducedMotion: boolean;
  ramp?: Rgb[];
  onPick?: (cell: string | null) => void;
  describe?: (cell: string) => string | null;
  focus?: MapFocus | null;
  panel?: RefObject<HTMLElement | null>;
  basemap?: Basemap;
  legible?: boolean;
  wind?: { field: WindField; hour: number; playing: boolean; onToggle: () => void } | null;
  onLocality?: (place: Locality | null) => void;
  flyTo?: FlyTarget | null;
  showGlobalGrid?: boolean;
  onViewChange?: (view: MapView) => void;
  marker?: string | null;
}

export default function HexMap(props: Props) {
  const { totals, selected, centers, showRaw, unit, area, drawing, draft, onAddVertex, theme, reducedMotion, onPick, describe, focus = null, panel, legible = false, wind = null, onLocality, flyTo = null, showGlobalGrid = true, onViewChange, marker = null } = props;
  const { lang, t } = useI18n();
  const ground = BASEMAP[props.basemap ?? theme];
  const groundId = props.basemap ?? theme;
  const ramp = props.ramp ?? EMBER;
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef(centers);
  frame.current = centers;
  const fit = (tilt = true): MapViewState => ({
    ...initialView(
      frame.current,
      container.current?.clientWidth ?? 0,
      container.current?.clientHeight ?? 0,
      tilt,
      overlayInsets(container.current),
    ),
    maxZoom: MAX_MAP_ZOOM,
  });
  const [viewState, setViewState] = useState<MapViewState>(() => ({ ...initialView(centers, 0, 0), maxZoom: MAX_MAP_ZOOM }));
  const flight = (duration: number) =>
    reducedMotion ? {} : { transitionDuration: duration, transitionInterpolator: new FlyToInterpolator({ curve: 1.25 }) };

  const owned = useRef(false);
  const localityTimer = useRef(0);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === 0 || entry.contentRect.height === 0) return;
      if (!owned.current) setViewState(fit());
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const frameKey = centers.length === 0 ? "" : `${centers.length}:${centers[0]!.join(",")}:${centers[centers.length - 1]!.join(",")}`;
  useEffect(() => {
    const element = container.current;
    if (!element || owned.current || element.clientWidth === 0 || element.clientHeight === 0) return;
    setViewState(fit());
  }, [frameKey]);

  useEffect(() => {
    if (drawing) setViewState((state) => ({ ...state, pitch: 0, bearing: 0 }));
  }, [drawing]);

  useEffect(() => {
    const element = container.current;
    if (!focus || !element || element.clientWidth === 0 || element.clientHeight === 0) return;
    const points = focus.cells.flatMap((cell) => cellToBoundary(cell).map(([lat, lng]): LngLat => [lng, lat]));
    if (points.length === 0) return;
    const { west, south, east, north } = boundsOf(points);
    const rect = element.getBoundingClientRect();
    const viewport = new WebMercatorViewport({ width: rect.width, height: rect.height });
    owned.current = true;
    const { longitude, latitude, zoom } = viewport.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding: focusPadding(rect, panel?.current?.getBoundingClientRect() ?? null) },
    );
    setViewState((state) => ({
      ...state,
      longitude,
      latitude,
      zoom: Math.min(zoom, FOCUS_MAX_ZOOM),
      ...(reducedMotion ? {} : { transitionDuration: 1100, transitionInterpolator: new FlyToInterpolator({ curve: 1.2 }) }),
    }));
  }, [focus]);

  useEffect(() => {
    if (!flyTo) return;
    if (flyTo.fitsRegion) {
      owned.current = false;
      setViewState((state) => ({ ...fit(state.pitch !== 0), ...flight(950) }));
      return;
    }
    owned.current = true;
    setViewState((state) => ({
      ...state,
      longitude: flyTo.longitude,
      latitude: flyTo.latitude,
      zoom: flyTo.zoom,
      ...(reducedMotion ? {} : { transitionDuration: 950, transitionInterpolator: new FlyToInterpolator({ curve: 1.25 }) }),
    }));
  }, [flyTo, reducedMotion]);

  const latestView = useRef(viewState);
  latestView.current = viewState;
  const projection = useCallback(() => {
    const element = container.current;
    if (!element || element.clientWidth === 0) return null;
    return new WebMercatorViewport({ ...latestView.current, width: element.clientWidth, height: element.clientHeight });
  }, []);
  const cameraKey = [viewState.longitude, viewState.latitude, viewState.zoom, viewState.pitch, viewState.bearing]
    .map((value) => (value ?? 0).toFixed(5))
    .join(",");

  const settled = useSettledViewport(
    viewState.longitude,
    viewState.latitude,
    viewState.zoom,
    container.current?.clientWidth ?? 1200,
    container.current?.clientHeight ?? 800,
    viewState.pitch ?? 0,
  );
  const targetRes = settled.resolution;
  const dataRes = useMemo(() => (totals[0] ? getResolution(totals[0].cell) : 15), [totals]);
  const bounds = settled.bounds;
  const rolledTotals = useMemo(() => rollupTotals(totals, targetRes), [totals, targetRes]);
  const visibleTotals = useMemo(() => cullTotals(rolledTotals, bounds, 650), [rolledTotals, bounds]);
  const occupied = useMemo(() => new Set(visibleTotals.map((cell) => cell.cell)), [visibleTotals]);
  const gridCells = useMemo(
    () =>
      showGlobalGrid
        ? viewportGrid(settled.latitude, settled.longitude, settled.zoom, settled.gridBounds, occupied, GRID_CELLS, dataRes)
        : [],
    [showGlobalGrid, settled.latitude, settled.longitude, settled.zoom, settled.gridBounds, occupied, dataRes],
  );
  const rolledSelected = useMemo(() => rollupCells(selected, targetRes), [selected, targetRes]);

  useEffect(() => {
    onViewChange?.({
      longitude: settled.longitude,
      latitude: settled.latitude,
      zoom: settled.zoom,
      resolution: targetRes,
      visibleCount: visibleTotals.length + gridCells.length,
    });
  }, [onViewChange, settled.longitude, settled.latitude, settled.zoom, targetRes, visibleTotals.length, gridCells.length]);

  const max = useMemo(() => rolledTotals.reduce((value, cell) => Math.max(value, cell.harmonized, cell.stacked), 0), [rolledTotals]);

  const value = (cell: CellTotal) => (showRaw ? cell.stacked : cell.harmonized);
  const closeUp = legible || viewState.zoom >= LABELS_ON_TOP_ZOOM;
  const heightScale = legible ? columnScale(Math.round(viewState.zoom * 10) / 10) : 1;
  const markerPath = useMemo<LngLat3[]>(() => {
    if (!marker) return [];
    const cell = getResolution(marker) > targetRes ? cellToParent(marker, targetRes) : marker;
    const total = rolledTotals.find((entry) => entry.cell === cell);
    const top = total ? sqrtScale(showRaw ? total.stacked : total.harmonized, max) * ELEVATION * heightScale : 0;
    const ring = cellToBoundary(cell).map(([lat, lng]): LngLat3 => [lng, lat, top + 200]);
    return ring.length ? [...ring, ring[0]!] : [];
  }, [marker, targetRes, rolledTotals, showRaw, max, heightScale]);

  const layers = useMemo(() => {
    const gridStroke: [number, number, number, number] =
      groundId === "light" ? [23, 24, 26, 30] : [238, 232, 223, 26];
    const gridFill: [number, number, number, number] =
      groundId === "light" ? [23, 24, 26, 4] : [255, 255, 255, 3];
    return [
      rasterLayer(`basemap-${groundId}`, ground.base, undefined, ground.maxZoom, "tint" in ground ? ground.tint : undefined),
      !closeUp && rasterLayer(`labels-${groundId}`, ground.labels, undefined, 16, "labelTint" in ground ? ground.labelTint : undefined),
      showGlobalGrid &&
        new H3HexagonLayer<string>({
          id: "global-grid",
          data: gridCells,
          getHexagon: (cell) => cell,
          extruded: false,
          filled: true,
          stroked: true,
          getFillColor: gridFill,
          getLineColor: gridStroke,
          lineWidthMinPixels: 1,
          pickable: !drawing && Boolean(onPick),
          autoHighlight: Boolean(onPick),
          highlightColor: [251, 182, 26, 48],
        }),
      new H3HexagonLayer<CellTotal>({
        id: "cells",
        data: visibleTotals,
        getHexagon: (cell) => cell.cell,
        extruded: true,
        elevationScale: heightScale,
        getElevation: (cell) => sqrtScale(value(cell), max) * 60000,
        getFillColor: (cell) => {
          const t = sqrtScale(value(cell), max);
          const [r, g, b] = sampleRamp(ramp, t);
          const dimmed = rolledSelected !== null && !rolledSelected.has(cell.cell);
          return [r, g, b, legible ? (dimmed ? 36 : cellAlpha(t)) : dimmed ? 50 : 235];
        },
        material: { ambient: 0.5, diffuse: 0.6, shininess: 24 },
        pickable: !drawing,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 90],
        coverage: 0.92,
        transitions: reducedMotion ? undefined : { getElevation: 600, getFillColor: 300 },
        updateTriggers: { getElevation: [showRaw, max], getFillColor: [showRaw, max, rolledSelected, ramp, legible] },
      }),
      ...(markerPath.length ? MARKER_STROKES : []).map(
        (stroke) =>
          new PathLayer<LngLat3[]>({
            id: `marker-${stroke.id}`,
            parameters: ON_TOP,
            data: [markerPath],
            getPath: (path) => path,
            getColor: stroke.color,
            widthUnits: "pixels",
            getWidth: stroke.width,
            jointRounded: true,
            updateTriggers: { getPath: [markerPath] },
          }),
      ),
      ...areaLayers(area, draft, theme),
      closeUp && rasterLayer(`labels-top-${groundId}`, ground.labels, ON_TOP, 16, "labelTint" in ground ? ground.labelTint : undefined),
    ];
  }, [markerPath, visibleTotals, gridCells, showGlobalGrid, rolledSelected, showRaw, area, draft, drawing, theme, max, reducedMotion, ramp, closeUp, legible, heightScale, ground, groundId, onPick]);

  const anchorTotal = useMemo(() => totals.find((cell) => cell.cell === focus?.anchor), [totals, focus]);
  let leader: { from: Point; to: Point } | null = null;
  const element = container.current;
  const panelElement = panel?.current;
  if (focus?.anchor && element && panelElement && element.clientWidth > 0) {
    const rect = element.getBoundingClientRect();
    const [lat, lng] = cellToLatLng(focus.anchor);
    const top = anchorTotal ? sqrtScale(value(anchorTotal), max) * ELEVATION * heightScale : 0;
    const viewport = new WebMercatorViewport({ ...viewState, width: rect.width, height: rect.height });
    const [x, y] = viewport.project([lng, lat, top]);
    const from: Point = [x ?? 0, y ?? 0];
    leader = { from, to: leaderEnd(from, rect, panelElement.getBoundingClientRect()) };
  }

  const tooltip = ({ object, layer }: PickingInfo<CellTotal | string>) => {
    if (!object) return null;
    if (typeof object === "string" || layer?.id === "global-grid") {
      const id = typeof object === "string" ? object : object.cell;
      const label = describe?.(id);
      if (label) return { text: `${label}\n${id}`, className: "map-tooltip" };
      return {
        text: `H3 res ${resolutionForZoom(viewState.zoom)} · ${id}\n${lang === "es" ? "Clic para inspeccionar celda" : "Click to inspect cell"}`,
        className: "map-tooltip",
      };
    }
    const label = describe?.(object.cell);
    if (label) return { text: `${label}\nTap to see what is happening here`, className: "map-tooltip" };
    return {
      html: `<strong>${formatCount(object.harmonized)}</strong> harmonized ${unitLabel(unit)}<br/>${formatCount(object.stacked)} raw stacked`,
      className: "map-tooltip",
    };
  };

  return (
    <div ref={container} className={drawing ? "map map--drawing" : "map"}>
      <DeckGL
        viewState={viewState}
        onViewStateChange={({ viewState: next, interactionState }) => {
          const gesture = interactionState?.isDragging || interactionState?.isPanning || interactionState?.isRotating || interactionState?.isZooming;
          if (gesture) owned.current = true;
          if (gesture || interactionState?.inTransition) {
            const view = next as MapViewState;
            setViewState(view);
            if (onLocality) {
              window.clearTimeout(localityTimer.current);
              localityTimer.current = window.setTimeout(() => {
                onLocality(
                  view.zoom >= DETAIL_ZOOM
                    ? { lat: view.latitude, lon: view.longitude, zoom: view.zoom }
                    : null,
                );
              }, 400);
            }
          }
        }}
        controller={{ doubleClickZoom: !drawing, dragRotate: !drawing }}
        layers={layers}
        getTooltip={tooltip as never}
        getCursor={({ isDragging }) => (drawing ? "crosshair" : isDragging ? "grabbing" : "grab")}
        onClick={(info) => {
          if (drawing) {
            if (info.coordinate) onAddVertex([info.coordinate[0]!, info.coordinate[1]!]);
          } else {
            const obj = info.object as CellTotal | string | undefined;
            const pickedCell = typeof obj === "string" ? obj : obj?.cell ?? null;
            onPick?.(pickedCell);
          }
        }}
      />
      {wind && (
        <WindParticles
          field={wind.field}
          hour={wind.hour}
          viewport={projection}
          cameraKey={cameraKey}
          playing={wind.playing}
          ink={groundId === "light" ? "dark" : "light"}
        />
      )}
      {leader && (
        <svg className="map__leader" aria-hidden="true">
          <line x1={leader.from[0]} y1={leader.from[1]} x2={leader.to[0]} y2={leader.to[1]} />
          <circle cx={leader.from[0]} cy={leader.from[1]} r="4" />
          <circle cx={leader.to[0]} cy={leader.to[1]} r="2.5" />
        </svg>
      )}
      <div className="map__controls">
        {wind && (
          <button type="button" className="map__button" onClick={wind.onToggle}>
            {wind.playing ? t.mapControls.pauseWind : t.mapControls.playWind}
          </button>
        )}
        <button
          type="button"
          className="map__button"
          onClick={() => {
            owned.current = false;
            setViewState({ ...fit(!drawing && viewState.pitch !== 0), ...flight(700) });
          }}
        >
          {t.mapControls.resetView}
        </button>
        <button
          type="button"
          className="map__button"
          aria-pressed={viewState.pitch === 0}
          onClick={() => setViewState((state) => ({ ...state, pitch: state.pitch ? 0 : TILT_PITCH, bearing: 0 }))}
        >
          {viewState.pitch ? t.mapControls.flat : t.mapControls.view3d}
        </button>
      </div>
      <p className="map__attribution">{ground.attribution}</p>
    </div>
  );
}
