import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { FlyToInterpolator, WebMercatorViewport, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { cellToBoundary, cellToLatLng } from "h3-js";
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
import { cullTotals, resolutionForZoom, rollupTotals, viewportGrid } from "../util/viewportH3";
import type { WindField } from "../util/wind";
import { WindParticles } from "./WindParticles";
import { BASEMAP, ON_TOP, areaLayers, initialView, rasterLayer, type Basemap } from "./mapLayers";

/** Where the camera should go, and the cell a line to the panel starts from. */
export interface MapFocus {
  /** The camera fits these cells. */
  cells: string[];
  anchor: string | null;
}

/** Close enough to read a town's name next to its cell, not so close the cell fills the screen. */
const FOCUS_MAX_ZOOM = 9.5;
/** From this zoom, place names are drawn over the columns so a town is never hidden by its own cell. */
const LABELS_ON_TOP_ZOOM = 6.5;
const ELEVATION = 60000;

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
  /** Colour ramp of the columns; viridis unless a view asks for another. */
  ramp?: Rgb[];
  /** A click outside drawing mode: the cell under the pointer, or `null` on empty ground. */
  onPick?: (cell: string | null) => void;
  /** Names the cell under the pointer for the tooltip, in words a visitor knows. */
  describe?: (cell: string) => string | null;
  /** Flies to these cells and links the anchor to {@link panel} with a line. */
  focus?: MapFocus | null;
  /** The floating panel the focus belongs to; the camera leaves its part of the map free. */
  panel?: RefObject<HTMLElement | null>;
  /** The ground under the columns; the theme's grey canvas unless a view asks for another. */
  basemap?: Basemap;
  /**
   * A map read by its towns: the ground shows through the cells, place names
   * stay over them at every zoom, and columns shrink as the camera closes in.
   */
  legible?: boolean;
  /** Wind streaks over the columns, at one hour of the field, with its play control. */
  wind?: { field: WindField; hour: number; playing: boolean; onToggle: () => void } | null;
  /** Close zoom loads the 300 km parent ring. Zooming back out drops those cells. */
  onLocality?: (place: Locality | null) => void;
  flyTo?: FlyTarget | null;
  showGlobalGrid?: boolean;
  onViewChange?: (view: MapView) => void;
}

export default function HexMap(props: Props) {
  const { totals, selected, centers, showRaw, unit, area, drawing, draft, onAddVertex, theme, reducedMotion, onPick, describe, focus = null, panel, legible = false, wind = null, onLocality, flyTo = null, showGlobalGrid = true, onViewChange } = props;
  const { lang, t } = useI18n();
  const ground = BASEMAP[props.basemap ?? theme];
  const groundId = props.basemap ?? theme;
  const ramp = props.ramp ?? EMBER;
  const container = useRef<HTMLDivElement>(null);
  const fit = () => initialView(centers, container.current?.clientWidth ?? 0, container.current?.clientHeight ?? 0);
  const [viewState, setViewState] = useState<MapViewState>(() => initialView(centers, 0, 0));

  // Until the visitor moves the camera or a focus moves it, the map frames the
  // region for whatever size it has; after that the camera is theirs and only
  // Reset view hands the framing back. The observer stays connected for the
  // map's life: the container can still be unsized when the map mounts, and it
  // changes whenever the layout does.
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

  // Corners are placed on the ground, so drawing happens from straight above
  // where no column hides the spot being clicked.
  useEffect(() => {
    if (drawing) setViewState((state) => ({ ...state, pitch: 0, bearing: 0 }));
  }, [drawing]);

  // The panel is mounted in the same commit as the focus, so its size is
  // known here; the camera fits the cells in the part of the map left free.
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
    // Only a new focus moves the camera; dragging afterwards is the visitor's.
  }, [focus]);

  useEffect(() => {
    if (!flyTo) return;
    owned.current = true;
    setViewState((state) => ({
      ...state,
      longitude: flyTo.longitude,
      latitude: flyTo.latitude,
      zoom: flyTo.zoom,
      ...(reducedMotion ? {} : { transitionDuration: 950, transitionInterpolator: new FlyToInterpolator({ curve: 1.25 }) }),
    }));
  }, [flyTo, reducedMotion]);

  // The particles project with the camera of the latest render.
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
  );
  const targetRes = settled.resolution;
  const bounds = settled.bounds;
  const rolledTotals = useMemo(() => rollupTotals(totals, targetRes), [totals, targetRes]);
  const visibleTotals = useMemo(() => cullTotals(rolledTotals, bounds, 650), [rolledTotals, bounds]);
  const occupied = useMemo(() => new Set(visibleTotals.map((cell) => cell.cell)), [visibleTotals]);
  const gridCells = useMemo(
    () => (showGlobalGrid ? viewportGrid(settled.latitude, settled.longitude, settled.zoom, bounds, occupied, 260) : []),
    [showGlobalGrid, settled.latitude, settled.longitude, settled.zoom, bounds, occupied],
  );

  useEffect(() => {
    onViewChange?.({
      longitude: settled.longitude,
      latitude: settled.latitude,
      zoom: settled.zoom,
      resolution: targetRes,
      visibleCount: visibleTotals.length + gridCells.length,
    });
  }, [onViewChange, settled.longitude, settled.latitude, settled.zoom, targetRes, visibleTotals.length, gridCells.length]);

  // Same scale for raw and harmonized so the toggle shows the real difference.
  const max = useMemo(() => rolledTotals.reduce((value, cell) => Math.max(value, cell.harmonized, cell.stacked), 0), [rolledTotals]);

  const value = (cell: CellTotal) => (showRaw ? cell.stacked : cell.harmonized);
  const closeUp = legible || viewState.zoom >= LABELS_ON_TOP_ZOOM;
  // A tenth of a zoom level is fine enough for the columns to shrink along.
  const heightScale = legible ? columnScale(Math.round(viewState.zoom * 10) / 10) : 1;

  const layers = useMemo(() => {
    const gridStroke: [number, number, number, number] =
      groundId === "light" ? [23, 24, 26, 36] : [238, 232, 223, 34];
    const gridFill: [number, number, number, number] =
      groundId === "light" ? [23, 24, 26, 6] : [251, 182, 26, 5];
    return [
      rasterLayer(`basemap-${groundId}`, ground.base, undefined, ground.maxZoom, "tint" in ground ? ground.tint : undefined),
      // Seen from afar, place names sit under the columns: context, never
      // covering the data. Close up they go on top, so a town can be found;
      // a legible map keeps them there at every zoom.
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
          const dimmed = selected !== null && !selected.has(cell.cell);
          return [r, g, b, legible ? (dimmed ? 36 : cellAlpha(t)) : dimmed ? 50 : 235];
        },
        material: { ambient: 0.5, diffuse: 0.6, shininess: 24 },
        pickable: !drawing,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 90],
        coverage: 0.92,
        transitions: reducedMotion ? undefined : { getElevation: 600, getFillColor: 300 },
        updateTriggers: { getElevation: [showRaw, max], getFillColor: [showRaw, max, selected, ramp, legible] },
      }),
      ...areaLayers(area, draft, theme),
      closeUp && rasterLayer(`labels-top-${groundId}`, ground.labels, ON_TOP, 16, "labelTint" in ground ? ground.labelTint : undefined),
    ];
  }, [visibleTotals, gridCells, showGlobalGrid, selected, showRaw, area, draft, drawing, theme, max, reducedMotion, ramp, closeUp, legible, heightScale, ground, groundId, onPick]);

  // The line follows the camera, so it is recomputed on every view change.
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
    // A town's name is shown as plain text so it is never read as HTML.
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
          // A change without a gesture or a transition is the controller echoing
          // the last state it knew, which can be stale against a framing we just
          // set; taking it would put the old camera back.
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
            setViewState(fit());
          }}
        >
          {t.mapControls.resetView}
        </button>
        <button
          type="button"
          className="map__button"
          aria-pressed={viewState.pitch === 0}
          onClick={() => setViewState((state) => ({ ...state, pitch: state.pitch ? 0 : 45, bearing: state.pitch ? 0 : -12 }))}
        >
          {viewState.pitch ? t.mapControls.flat : t.mapControls.view3d}
        </button>
      </div>
      <p className="map__attribution">{ground.attribution}</p>
    </div>
  );
}
