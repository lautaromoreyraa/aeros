import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cellToLatLng, getResolution, gridDisk } from "h3-js";
import type { EarlyWarning, Unit } from "../api/types";
import { AnnualChart } from "../components/AnnualChart";
import { CalendarHeatmap, countScaleMax, type CalendarView } from "../components/CalendarHeatmap";
import { GlobalNavigator } from "../components/GlobalNavigator";
import { Legend } from "../components/Legend";
import { TerrainFacts } from "../components/TerrainFacts";
import { SiMark } from "../components/SiMark";
import { MonthTimeline } from "../components/MonthTimeline";
import { SectorOverview } from "../components/SectorOverview";
import type { MapFocus } from "../components/HexMap";
import { useFireWeather } from "../hooks/useFireWeather";
import { usePrefersReducedMotion } from "../hooks/useMediaQuery";
import { usePlaces } from "../hooks/usePlaces";
import { useRememberedChoice } from "../hooks/useRememberedChoice";
import type { LoadedRegion } from "../hooks/useRegion";
import { useSectorCalendars } from "../hooks/useSectorCalendars";
import { useWind } from "../hooks/useWind";
import { useI18n } from "../i18n/I18nContext";
import { cellTotals, yearlyTotals, type CellTotal } from "../util/aggregation";
import type { Area, LngLat } from "../util/area";
import { BLAZE, toCss } from "../util/colorRamp";
import { criticalPeriod } from "../util/criticalPeriod";
import type { AlertDecision } from "../util/earlyWarning";
import { daysAhead, nodesNear, summarizeDays } from "../util/fireWeather";
import { terrainBrief, worstLevel } from "../util/terrainBrief";
import { unitLabel } from "../util/format";
import type { GlobalPreset } from "../util/globalRegions";
import { monthKey, monthOfYear, yearOf } from "../util/months";
import { COUNTRY_NAMES, placeLabel, placeNear } from "../util/places";
import { eraComparison, recordAt } from "../util/sectorKpis";
import { WHOLE_REGION, cellsOfSector, demoSectors } from "../util/sectors";
import { hourIndexAt } from "../util/wind";

const HexMap = lazy(() => import("../components/HexMap"));

type Tab = "overview" | "calendar" | "anomalies" | "trend";

const UNITS: Unit[] = ["hotspots", "cell_days"];

// Stable references: a new object per render would rebuild the map layers.
const WHOLE: Area = { kind: "region" };
const NO_DRAFT: LngLat[] = [];
const NOTHING = () => {};

/** How fast the timeline advances while it plays. */
const STEP_MS = 450;

interface Props {
  region: LoadedRegion;
  unit: Unit;
  onUnitChange: (unit: Unit) => void;
  earlyWarning: EarlyWarning | null;
  alertDecision: AlertDecision;
}

const busiestCell = (totals: CellTotal[], cells: string[]): string | null => {
  const wanted = new Set(cells);
  let best: CellTotal | null = null;
  for (const cell of totals) if (wanted.has(cell.cell) && (!best || cell.harmonized > best.harmonized)) best = cell;
  return best?.cell ?? null;
};

const percent = (change: number) => `${change >= 0 ? "+" : "−"}${Math.abs(Math.round(change * 100))} %`;

/**
 * One screen: the terrain fills it and a timeline moves every figure. Tapping a
 * zone on the map floats its dashboard over the map; closing it, pressing
 * Escape or tapping empty ground puts the map back in full. The page only
 * composes; the figures come from `util/sectorKpis` and the sectors from
 * `util/sectors`.
 */
export function TerrainPage({ region, unit, onUnitChange, earlyWarning, alertDecision }: Props) {
  const { lang, t } = useI18n();
  const reducedMotion = usePrefersReducedMotion();
  /** The zone whose dashboard is open; `null` while the map is shown alone. */
  const [sectorId, setSectorId] = useState<string | null>(null);
  /** The tapped cell: the camera closes in on it and the line starts there. */
  const [anchor, setAnchor] = useState<string | null>(null);
  /** The anchor came from a tap on the map, not from a pick in the zone list. */
  const [tapped, setTapped] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  // Wind is one more layer of the terrain, always on.
  const windState = useWind();
  const places = usePlaces(region.cells.resolution);
  const [windPlaying, setWindPlaying] = useRememberedChoice("aeros-wind", !reducedMotion);
  const wind = useMemo(
    () =>
      windState?.status === "ready"
        ? { field: windState.data, hour: hourIndexAt(windState.data, Date.now()), playing: windPlaying, onToggle: () => setWindPlaying(!windPlaying) }
        : null,
    [windState, windPlaying, setWindPlaying],
  );
  const [tab, setTab] = useState<Tab>("overview");
  const [month, setMonth] = useState(region.lastMonth);
  const [playing, setPlaying] = useState(false);
  const [globalCell, setGlobalCell] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>("gran-chaco");
  const [flyTo, setFlyTo] = useState<{ longitude: number; latitude: number; zoom: number; key: number } | null>(null);
  const [viewInfo, setViewInfo] = useState<{ resolution: number; visibleCount: number } | null>(null);

  const handlePreset = useCallback((preset: GlobalPreset) => {
    setActivePreset(preset.id);
    setFlyTo((prev) => ({
      longitude: preset.longitude,
      latitude: preset.latitude,
      zoom: preset.zoom,
      key: (prev?.key ?? 0) + 1,
    }));
  }, []);

  const tabs: { value: Tab; label: string }[] = [
    { value: "overview", label: lang === "es" ? "Resumen" : "Overview" },
    { value: "calendar", label: lang === "es" ? "Calendario" : "Calendar" },
    { value: "anomalies", label: lang === "es" ? "Anomalías" : "Anomalies" },
    { value: "trend", label: lang === "es" ? "Tendencia" : "Trend" },
  ];

  const sectors = useMemo(() => demoSectors(region.centers), [region.centers]);
  const calendars = useSectorCalendars(region.unit, sectors, region.firstMonth, region.lastMonth);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(
      () => setMonth((current) => (current >= region.lastMonth ? region.firstMonth : current + 1)),
      STEP_MS,
    );
    return () => window.clearInterval(timer);
  }, [playing, region.firstMonth, region.lastMonth]);

  // The terrain is the mean of the whole record, so it does not move with the timeline.
  const totals = useMemo(
    () => cellTotals(region.cells, 0, region.lastMonth - region.firstMonth),
    [region.cells, region.firstMonth, region.lastMonth],
  );
  const centers = useMemo(() => region.centers.map((cell) => cell.center), [region.centers]);
  const selected = useMemo(() => {
    const cells = sectorId === null ? null : cellsOfSector(sectors, sectorId);
    return cells ? new Set(cells) : null;
  }, [sectors, sectorId]);
  const mapFocus = useMemo<MapFocus | null>(() => {
    if (sectorId === null) return null;
    // A tap closes in on that cell, near enough to read the towns in it; the
    // list frames the whole zone, as it names no cell.
    if (anchor && selected?.has(anchor)) return { cells: gridDisk(anchor, 1), anchor };
    return { cells: [...(selected ?? new Set(region.centers.map((cell) => cell.cell)))], anchor };
  }, [sectorId, anchor, selected, region.centers]);
  const sectorOfCell = useMemo(
    () => new Map(sectors.flatMap((sector) => sector.cells.map((cell) => [cell, sector.id] as const))),
    [sectors],
  );
  const fireWeather = useFireWeather();
  /**
   * Worst fire weather still ahead, over the tapped cell or the open zone.
   * A forecast whose days are all past does not move the decision.
   */
  const weatherLevel = useMemo(() => {
    if (sectorId === null || fireWeather.status !== "ready" || !fireWeather.data) return null;
    const field = fireWeather.data;
    const anchorCenter = anchor ? region.centers.find((cell) => cell.cell === anchor)?.center : undefined;
    const points =
      tapped && anchorCenter
        ? [anchorCenter]
        : region.centers.filter((cell) => !selected || selected.has(cell.cell)).map((cell) => cell.center);
    const ahead = daysAhead(
      summarizeDays(field, nodesNear(field.grid, points)),
      new Date().toISOString().slice(0, 10),
    );
    if (ahead.stale) return null;
    return worstLevel(ahead.days.map((day) => day.level));
  }, [sectorId, fireWeather, tapped, anchor, selected, region.centers]);

  const close = useCallback(() => {
    setSectorId(null);
    setGlobalCell(null);
    setAnchor(null);
    setTapped(false);
  }, []);
  const pick = useCallback(
    (cell: string | null) => {
      if (!cell) return close();
      const id = sectorOfCell.get(cell);
      if (!id) {
        setSectorId(null);
        setGlobalCell(cell);
        setAnchor(cell);
        setTapped(true);
        return;
      }
      setGlobalCell(null);
      setSectorId(id);
      setAnchor(cell);
      setTapped(true);
    },
    [sectorOfCell, close],
  );
  /** Picked from the list instead of the map: the zone's busiest cell stands in for the tap. */
  const choose = useCallback(
    (id: string | null) => {
      const cells = id === null ? null : cellsOfSector(sectors, id);
      if (id === null) return close();
      setSectorId(id);
      setAnchor(cells ? busiestCell(totals, cells) : null);
      setTapped(false);
    },
    [sectors, totals, close],
  );

  useEffect(() => {
    if (sectorId === null) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sectorId, close]);

  // A newly opened zone is announced by moving focus to its name.
  useEffect(() => {
    if (sectorId !== null) headingRef.current?.focus({ preventScroll: true });
  }, [sectorId]);

  const year = yearOf(month);
  const monthInYear = monthOfYear(month);
  const records = (sectorId !== null && calendars.byId[sectorId]) || [];
  const season = useMemo(() => criticalPeriod(records), [records]);
  const era = useMemo(() => eraComparison(yearlyTotals(records)), [records]);
  const view: CalendarView = tab === "anomalies" ? "anomaly" : "harmonized";
  const max = useMemo(() => countScaleMax(records), [records]);
  const focus = recordAt(records, year, monthInYear) ?? null;

  const zones = [
    { id: WHOLE_REGION, name: "Whole region", place: `${region.centers.length} H3 cells` },
    ...sectors.map(({ id, name, place }) => ({ id, name, place })),
  ];
  const current = zones.find((zone) => zone.id === sectorId);
  // A tapped cell is named after the town people know it by; a zone picked
  // from the list keeps the zone's own name.
  const here = tapped && anchor && places ? placeNear(places, anchor) : null;
  // A tap is that cell. A zone from the list is its busiest flagged cell.
  const briefCells = useMemo(() => {
    if (tapped && anchor) return [anchor];
    if (selected) return [...selected];
    return region.centers.map((cell) => cell.cell);
  }, [tapped, anchor, selected, region.centers]);
  const brief = useMemo(
    () => terrainBrief({ cellIds: briefCells, report: earlyWarning, decision: alertDecision, weather: weatherLevel }),
    [briefCells, earlyWarning, alertDecision, weatherLevel],
  );
  const describe = useCallback(
    (cell: string) => {
      const near = places ? placeNear(places, cell) : null;
      return near ? placeLabel(near) : null;
    },
    [places],
  );

  const windTime = wind
    ? (() => {
        const parsed = Date.parse(wind.field.hours[wind.hour] ?? "");
        return Number.isNaN(parsed)
          ? ""
          : ` (${new Intl.DateTimeFormat(lang === "es" ? "es-AR" : "en-US", { hour: "numeric", minute: "2-digit" }).format(parsed)})`;
      })()
    : "";
  const windLegend = wind
    ? windPlaying
      ? lang === "es"
        ? `Viento ahora${windTime}: las líneas se mueven según su dirección; más brillante y rápido indica mayor intensidad.`
        : `Wind now${windTime}: the streaks move the way it blows; brighter and faster means stronger.`
      : lang === "es"
      ? `Viento ahora${windTime}: cada flecha apunta hacia donde sopla; más brillante y larga indica mayor intensidad.${
          reducedMotion ? " Pausado por preferencia del dispositivo; pulse Animar viento para ver el movimiento." : ""
        }`
      : `Wind now${windTime}: each arrow points the way it blows; brighter and longer means stronger.${
          reducedMotion ? " Paused because this device asks for less motion; press Play wind to see it move." : ""
        }`
    : null;

  return (
    <div className="terrain">
      <section className="terrain__map" aria-label={lang === "es" ? `Mapa de actividad de fuego acumulada desde ${yearOf(region.firstMonth)}` : `Map of how much fire each area has had since ${yearOf(region.firstMonth)}`}>
        <Suspense fallback={<div className="map map--loading">{t.earlyWarning.mapLoading}</div>}>
          <HexMap
            totals={totals}
            selected={selected}
            centers={centers}
            showRaw={false}
            unit={region.unit}
            area={WHOLE}
            drawing={false}
            draft={NO_DRAFT}
            onAddVertex={NOTHING}
            theme="dark"
            reducedMotion={reducedMotion}
            ramp={BLAZE}
            legible
            onPick={pick}
            focus={mapFocus}
            panel={panelRef}
            wind={wind}
            basemap="physical"
            describe={describe}
            flyTo={flyTo}
            onViewChange={setViewInfo}
          />
        </Suspense>
        <SiMark place="map" dark />

        <div className="terrain__toolbar">
          <GlobalNavigator
            activeId={activePreset}
            onSelect={handlePreset}
            resolution={viewInfo?.resolution}
            visibleCount={viewInfo?.visibleCount}
          />
          <fieldset className="segmented" aria-label={t.explorer.hotspots}>
            {UNITS.map((option) => (
              <label key={option}>
                <input type="radio" name="terrain-unit" checked={unit === option} onChange={() => onUnitChange(option)} />
                {unitLabel(option, "toggle", lang)}
              </label>
            ))}
          </fieldset>
          {/* The same choice as tapping the map, for keyboards and screen readers. */}
          <select
            className="terrain__zone"
            aria-label={lang === "es" ? "Zona" : "Zone"}
            value={sectorId ?? ""}
            onChange={(event) => choose(event.target.value || null)}
          >
            <option value="">{lang === "es" ? "Seleccione una zona en el mapa" : "Tap a zone on the map"}</option>
            {zones.map((zone) => (
              <option key={zone.id} value={zone.id}>
                {zone.id === WHOLE_REGION && lang === "es" ? "Toda la región" : zone.name}
              </option>
            ))}
          </select>
          <div className="terrain__legend terrain__scale">
            <span>{t.terrain.lessFire}</span>
            <span
              className="terrain__ramp"
              style={{ background: `linear-gradient(to right, ${BLAZE.map((stop) => toCss(stop)).join(", ")})` }}
              aria-hidden="true"
            />
            <span>{t.terrain.moreFire}</span>
          </div>
          <p className="terrain__legend">
            {lang === "es"
              ? `Más alta y más roja: mayor actividad de fuego acumulada desde ${yearOf(region.firstMonth)}.`
              : `Taller and redder: higher fire risk in that area since ${yearOf(region.firstMonth)}.`}
          </p>
          {windState?.status === "error" && (
            <p className="terrain__legend" role="status">
              The wind could not be loaded: {windState.message}
            </p>
          )}
          {wind && (
            <p className="terrain__legend">
              {windLegend}{" "}
              <a className="credit-link" href="https://open-meteo.com/">
                Weather data by Open-Meteo.com
              </a>
            </p>
          )}
        </div>

        {globalCell && !current && (
          <aside ref={panelRef} className="terrain__panel" aria-labelledby="terrain-global-title">
            <div className="terrain__head">
              <div>
                <h2 id="terrain-global-title" className="panel__title">
                  H3 · {globalCell}
                </h2>
                <p className="summary__note">
                  {(() => {
                    const [lat, lon] = cellToLatLng(globalCell);
                    return `Res ${getResolution(globalCell)} · ${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
                  })()}
                </p>
              </div>
              <button
                type="button"
                className="terrain__close"
                onClick={close}
                aria-label={lang === "es" ? "Cerrar" : "Close"}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <p className="summary__note">
              {lang === "es"
                ? "Celda H3 global activa. Los paneles históricos armonizados se cargan automáticamente para regiones con archivo publicado."
                : "Active global H3 cell. Harmonized historical panels load automatically for regions with published archives."}
            </p>
          </aside>
        )}

        {current && (
          <aside ref={panelRef} className="terrain__panel" aria-labelledby="terrain-zone-title">
            <div className="terrain__head">
              <div>
                <h2 id="terrain-zone-title" ref={headingRef} tabIndex={-1} className="panel__title">
                  {here ? placeLabel(here) : current.name}
                </h2>
                <p className="summary__note">
                  {here ? `${COUNTRY_NAMES[here.place.country] ?? here.place.country} · ${current.name} zone` : current.place}
                </p>
              </div>
              <button
                type="button"
                className="terrain__close"
                onClick={close}
                aria-label={`Close ${here ? placeLabel(here) : current.name}`}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <TerrainFacts brief={brief} />

            {calendars.status === "error" && (
              <p className="field-error" role="alert">
                {lang === "es"
                  ? `No se pudieron calcular los calendarios de los sectores: ${calendars.message}`
                  : `Could not compute the sector calendars: ${calendars.message}`}
              </p>
            )}

            <details className="terrain__history">
              <summary>{lang === "es" ? "Historia de este lugar" : "History of this place"}</summary>
            <div className="tabs tabs--panel" role="tablist" aria-label={lang === "es" ? "Historia" : "History"}>
              {tabs.map((option) => (                <button
                  key={option.value}
                  type="button"
                  role="tab"
                  id={`terrain-tab-${option.value}`}
                  aria-selected={tab === option.value}
                  aria-controls="terrain-tabpanel"
                  className="tabs__tab"
                  onClick={() => setTab(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div
              id="terrain-tabpanel"
              role="tabpanel"
              aria-labelledby={`terrain-tab-${tab}`}
              className="terrain__tabpanel"
              aria-busy={calendars.status === "loading"}
            >
              {tab === "overview" && <SectorOverview records={records} unit={region.unit} year={year} month={monthInYear} />}
              {(tab === "calendar" || tab === "anomalies") && (
                <>
                  <Legend view={view} max={max} unit={region.unit} />
                  <CalendarHeatmap
                    records={records}
                    view={view}
                    unit={region.unit}
                    criticalMonths={season.months}
                    peakMonth={season.peak_month ?? null}
                    selected={focus}
                    onSelect={(picked) => {
                      setPlaying(false);
                      setMonth(monthKey(picked.year, picked.month_of_year));
                    }}
                  />
                </>
              )}
              {tab === "trend" && (
                <>
                  <AnnualChart records={records} unit={region.unit} showRaw />
                  <p className="summary__note">
                    {era.stackedChange !== null && era.harmonizedChange !== null
                      ? lang === "es"
                        ? `Conteo acumulado directo: ${era.late[0]}–${era.late[1]} muestra ${percent(era.stackedChange)} más actividad que ${era.early[0]}–${era.early[1]}. Armonizado, la diferencia es ${percent(era.harmonizedChange)}: la variación real del fuego, sin el salto del recambio satelital.`
                        : `Stacked as delivered, ${era.late[0]}–${era.late[1]} looks ${percent(era.stackedChange)} busier than ${era.early[0]}–${era.early[1]}. Harmonized, the difference is ${percent(era.harmonizedChange)}: the part that is fire, not the change of satellite.`
                      : lang === "es"
                        ? "No hay suficientes años completos para comparar las eras satelitales."
                        : "There are not enough complete years to compare the satellite eras."}
                  </p>
                </>
              )}
            </div>
            </details>
          </aside>
        )}
      </section>

      <MonthTimeline
        first={region.firstMonth}
        last={region.lastMonth}
        value={month}
        onChange={(next) => {
          setPlaying(false);
          setMonth(next);
        }}
        playing={playing}
        onTogglePlay={() => setPlaying((value) => !value)}
      />
    </div>
  );
}
