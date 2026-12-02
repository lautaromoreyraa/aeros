import { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { FlyToInterpolator, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { getResolution } from "h3-js";
import type { FlyTarget, MapView } from "../hooks/useGlobalNavigation";
import { useSettledViewport } from "../hooks/useSettledViewport";
import { useI18n } from "../i18n/I18nContext";
import type { Area, LngLat } from "../util/area";
import type { Rgb } from "../util/colorRamp";
import { GRID_CELLS, MAX_MAP_ZOOM, cachedCellCenter, inBounds, rollupCells, rollupStrongest, viewportGrid } from "../util/viewportH3";
import { BASEMAP, areaLayers, initialView, overlayInsets, rasterLayer } from "./mapLayers";

export interface RiskCell {
  cell: string;
  color: Rgb;
  tooltip: string[];
  emphasis?: boolean;
}

interface Props {
  cells: RiskCell[];
  context: string[];
  centers: LngLat[];
  selected?: ReadonlySet<string> | null;
  area?: Area;
  drawing?: boolean;
  draft?: LngLat[];
  onAddVertex?: (point: LngLat) => void;
  theme: "light" | "dark";
  flyTo?: FlyTarget | null;
  onViewChange?: (view: MapView) => void;
}

const CONTEXT_CELLS = 1200;
const EMPHASIS_STROKES: { id: string; width: number; color: [number, number, number, number] }[] = [
  { id: "halo", width: 5, color: [12, 10, 8, 230] },
  { id: "line", width: 2, color: [255, 255, 255, 255] },
];

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

export default function RiskMap(props: Props) {
  const { cells, context, centers, selected = null, area = { kind: "region" }, drawing = false, draft = [], onAddVertex, theme, flyTo = null, onViewChange } = props;
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef(centers);
  frame.current = centers;
  const owned = useRef(false);
  const fit = (): MapViewState => ({
    ...initialView(
      frame.current,
      container.current?.clientWidth ?? 0,
      container.current?.clientHeight ?? 0,
      false,
      overlayInsets(container.current),
    ),
    maxZoom: MAX_MAP_ZOOM,
  });
  const [viewState, setViewState] = useState<MapViewState>(() => ({ ...initialView(centers, 0, 0, false), maxZoom: MAX_MAP_ZOOM }));
  const flight = (duration: number) => ({
    transitionDuration: duration,
    transitionInterpolator: new FlyToInterpolator({ curve: 1.25 }),
  });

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
    if (!flyTo) return;
    if (flyTo.fitsRegion) {
      owned.current = false;
      setViewState({ ...fit(), ...flight(950) });
      return;
    }
    owned.current = true;
    setViewState((state) => ({
      ...state,
      longitude: flyTo.longitude,
      latitude: flyTo.latitude,
      zoom: flyTo.zoom,
      ...flight(950),
    }));
  }, [flyTo]);

  const settled = useSettledViewport(
    viewState.longitude,
    viewState.latitude,
    viewState.zoom,
    container.current?.clientWidth ?? 1200,
    container.current?.clientHeight ?? 800,
  );
  const targetRes = settled.resolution;
  const bounds = settled.bounds;
  const visibleContext = useMemo(() => {
    const rolled = rollupCells(new Set(context), targetRes) ?? new Set<string>();
    const result: { cell: string; distance: number }[] = [];
    for (const cell of rolled) {
      const [lng, lat] = cachedCellCenter(cell);
      if (inBounds(lng, lat, bounds)) {
        result.push({ cell, distance: (lng - settled.longitude) ** 2 + (lat - settled.latitude) ** 2 });
      }
    }
    return result
      .sort((a, b) => a.distance - b.distance)
      .slice(0, CONTEXT_CELLS)
      .map((entry) => entry.cell);
  }, [context, bounds, targetRes, settled.longitude, settled.latitude]);
  const shownCells = useMemo(
    () => rollupStrongest(cells, targetRes, (cell) => (cell.emphasis ? 1 : 0)),
    [cells, targetRes],
  );
  const contextRes = useMemo(() => (context[0] ? getResolution(context[0]) : 15), [context]);
  const emphasis = useMemo(
    () => [...(rollupCells(new Set(cells.filter((cell) => cell.emphasis).map((cell) => cell.cell)), targetRes) ?? [])],
    [cells, targetRes],
  );
  const occupied = useMemo(
    () => new Set([...visibleContext, ...cells.map((c) => c.cell)]),
    [visibleContext, cells],
  );
  const gridCells = useMemo(
    () => viewportGrid(settled.latitude, settled.longitude, settled.zoom, settled.gridBounds, occupied, GRID_CELLS, contextRes),
    [settled.latitude, settled.longitude, settled.zoom, settled.gridBounds, occupied, contextRes],
  );

  useEffect(() => {
    onViewChange?.({
      longitude: settled.longitude,
      latitude: settled.latitude,
      zoom: settled.zoom,
      resolution: targetRes,
      visibleCount: visibleContext.length + gridCells.length + cells.length,
    });
  }, [onViewChange, settled.longitude, settled.latitude, settled.zoom, targetRes, visibleContext.length, gridCells.length, cells.length]);

  const layers = useMemo(() => {
    const outline: [number, number, number, number] = theme === "dark" ? [236, 232, 225, 120] : [23, 24, 26, 100];
    const regionFill: [number, number, number, number] = theme === "dark" ? [255, 255, 255, 22] : [23, 24, 26, 14];
    const gridStroke: [number, number, number, number] = theme === "dark" ? [238, 232, 223, 18] : [23, 24, 26, 16];
    return [
      rasterLayer(`basemap-${theme}`, BASEMAP[theme].base, undefined, 16, theme === "dark" ? BASEMAP.dark.tint : undefined),
      rasterLayer(`labels-${theme}`, BASEMAP[theme].labels, undefined, 16, theme === "dark" ? BASEMAP.dark.labelTint : undefined),
      new H3HexagonLayer<string>({
        id: "global-grid",
        data: gridCells,
        getHexagon: (cell) => cell,
        filled: false,
        stroked: true,
        extruded: false,
        getLineColor: gridStroke,
        lineWidthMinPixels: 1,
      }),
      new H3HexagonLayer<string>({
        id: "context",
        data: visibleContext,
        getHexagon: (cell) => cell,
        filled: true,
        getFillColor: regionFill,
        stroked: true,
        extruded: false,
        getLineColor: outline,
        lineWidthMinPixels: 1,
      }),
      new H3HexagonLayer<RiskCell>({
        id: "risk",
        data: shownCells,
        getHexagon: (cell) => cell.cell,
        extruded: false,
        stroked: true,
        getFillColor: (cell) => {
          const dimmed = selected !== null && !selected.has(cell.cell);
          return [...cell.color, dimmed ? 60 : 215];
        },
        getLineColor: (cell) => (cell.emphasis ? (theme === "dark" ? [255, 255, 255, 255] : [20, 16, 10, 255]) : outline),
        getLineWidth: (cell) => (cell.emphasis ? 3 : 1),
        lineWidthUnits: "pixels",
        pickable: !drawing,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 90],
        updateTriggers: { getFillColor: [selected], getLineColor: [theme] },
      }),
      ...EMPHASIS_STROKES.map(
        (stroke) =>
          new H3HexagonLayer<string>({
            id: `emphasis-${stroke.id}`,
            data: emphasis,
            getHexagon: (cell) => cell,
            filled: false,
            stroked: true,
            extruded: false,
            getLineColor: stroke.color,
            getLineWidth: stroke.width,
            lineWidthUnits: "pixels",
          }),
      ),
      ...areaLayers(area, draft, theme),
    ];
  }, [shownCells, emphasis, visibleContext, gridCells, selected, area, draft, drawing, theme]);

  const tooltip = ({ object }: PickingInfo<RiskCell>) =>
    object && {
      html: object.tooltip.map((line, index) => (index ? escapeHtml(line) : `<strong>${escapeHtml(line)}</strong>`)).join("<br/>"),
      className: "map-tooltip",
    };

  return (
    <div ref={container} className={drawing ? "map map--drawing" : "map"}>
      <DeckGL
        viewState={viewState}
        onViewStateChange={({ viewState: next, interactionState }) => {
          const gesture = interactionState?.isDragging || interactionState?.isPanning || interactionState?.isZooming;
          if (gesture) owned.current = true;
          if (gesture || interactionState?.inTransition) setViewState(next as MapViewState);
        }}
        controller={{ doubleClickZoom: !drawing, dragRotate: false }}
        layers={layers}
        getTooltip={tooltip as never}
        getCursor={({ isDragging }) => (drawing ? "crosshair" : isDragging ? "grabbing" : "grab")}
        onClick={(info) => {
          if (drawing && info.coordinate && onAddVertex) onAddVertex([info.coordinate[0]!, info.coordinate[1]!]);
        }}
      />
      <div className="map__controls">
        <button
          type="button"
          className="map__button"
          onClick={() => {
            owned.current = false;
            setViewState({ ...fit(), ...flight(700) });
          }}
        >
          {t.mapControls.resetView}
        </button>
      </div>
      <p className="map__attribution">Basemap: Esri, HERE, Garmin, © OpenStreetMap contributors</p>
    </div>
  );
}
