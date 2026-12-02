import { aggregateCalendar, closeOpenMonth, inRange } from "../util/aggregation";
import {
  cellsFromParents,
  cellsFromTiles,
  parentsInRing,
  type ParentIndex,
  type ParentTile,
} from "../util/parents";
import type {
  CalendarDataSource,
  CalendarQuery,
  CalendarRecord,
  CellsMonthly,
  CriticalPeriod,
  DatasetMeta,
  EarlyWarning,
  Forecast,
  MorningRecord,
  RegionData,
  Unit,
  Validation,
} from "./types";

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return (await response.json()) as T;
}

/** A product that is not published yet is a normal state, not an error. */
export async function getOptionalJson<T>(url: string): Promise<T | null> {
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return (await response.json()) as T;
}

export async function getOptionalStaticJson<T>(url: string): Promise<T | null> {
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    console.warn(`${url} answered with the HTML fallback; treating it as not published`);
    return null;
  }
  return (await response.json()) as T;
}

/**
 * Serves the demo artifacts copied to `public/data/<unit>/` and aggregates the
 * selected cells in the browser, with the same rules the model uses for the
 * region calendar.
 */
interface CellPanel {
  cell: string;
  resolution: number;
  harmonized: boolean;
  unit: Unit;
  months: string[];
  columns: string[];
  values: CellsMonthly["cells"][number]["values"];
  calendar: CalendarRecord[];
}

export class StaticCalendarSource implements CalendarDataSource {
  private readonly regions = new Map<Unit, Promise<RegionData>>();
  private readonly panels = new Map<string, Promise<CellPanel | null>>();

  constructor(private readonly baseUrl: string) {}

  loadRegion(unit: Unit): Promise<RegionData> {
    const cached = this.regions.get(unit);
    if (cached) return cached;
    const base = `${this.baseUrl}/${unit}`;
    // Validation, drift, metadata and the critical period are context: the
    // calendar works without them.
    const optional = <T>(name: string, fallback: T) => getJson<T>(`${base}/${name}`).catch(() => fallback);
    const parents = getOptionalStaticJson<ParentIndex>(`${base}/parents/index.json`);
    const region = Promise.all([
      parents.then((index) => (index ? cellsFromParents(index) : getJson<CellsMonthly>(`${base}/cells_monthly.json`))),
      getJson<CalendarRecord[]>(`${base}/calendar_region.json`),
      optional<Validation | null>("validation.json", null),
      optional<MorningRecord[]>("morning.json", []),
      optional<DatasetMeta | null>("meta.json", null),
      optional<CriticalPeriod | null>("critical_period.json", null),
    ]).then(([cells, regionRecords, validation, morning, meta, criticalPeriod]) => ({
      unit,
      meta,
      criticalPeriod,
      cells,
      region: closeOpenMonth(regionRecords),
      validation,
      morning,
    }));
    this.regions.set(unit, region);
    // A failed load must not be cached forever, so a retry can succeed.
    region.catch(() => this.regions.delete(unit));
    return region;
  }

  /**
   * Child cells for the parents covering `lat`/`lon`. Parents outside that
   * ring are not requested, so a locality does not download the biome.
   */
  async loadRing(unit: Unit, lat: number, lon: number): Promise<CellsMonthly> {
    const base = `${this.baseUrl}/${unit}`;
    const index = await getJson<ParentIndex>(`${base}/parents/index.json`);
    const known = new Set(index.parents.map((parent) => parent.parent));
    const wanted = parentsInRing(lat, lon, index.parent_resolution, index.ring).filter((id) => known.has(id));
    const tiles = (
      await Promise.all(wanted.map((id) => getJson<ParentTile>(`${base}/parents/${id}.json`)))
    );
    return cellsFromTiles(index, tiles);
  }

  /**
   * One file for the cell on screen or the alerting cell. No index, no neighbor.
   * A 404 leaves the study region in place.
   */
  async loadCell(unit: Unit, cell: string): Promise<(RegionData & { placeCell: string }) | null> {
    const panel = await this.panel(unit, cell);
    if (!panel) return null;
    return {
      unit,
      placeCell: panel.cell,
      meta: null,
      criticalPeriod: null,
      cells: {
        resolution: panel.resolution,
        months: panel.months,
        columns: panel.columns,
        cells: [{ cell: panel.cell, values: panel.values }],
      },
      region: closeOpenMonth(panel.calendar),
      validation: null,
      morning: [],
    };
  }

  private panel(unit: Unit, cell: string): Promise<CellPanel | null> {
    const key = `${unit}/${cell}`;
    const cached = this.panels.get(key);
    if (cached) {
      this.panels.delete(key);
      this.panels.set(key, cached);
      return cached;
    }
    if (this.panels.size >= 120) {
      const oldest = this.panels.keys().next().value;
      if (oldest !== undefined) this.panels.delete(oldest);
    }
    const loading = getOptionalStaticJson<CellPanel>(`${this.baseUrl}/panels/${cell}.json`).then((body) =>
      body && body.harmonized === true && body.unit === unit && body.cell === cell ? body : null,
    );
    this.panels.set(key, loading);
    loading.catch(() => this.panels.delete(key));
    return loading;
  }

  async calendar(query: CalendarQuery): Promise<CalendarRecord[]> {
    const only = query.cells?.length === 1 ? query.cells[0] : undefined;
    if (only) {
      const panel = await this.panel(query.unit, only);
      if (panel) return inRange(closeOpenMonth(panel.calendar), query.start, query.end);
    }
    const { cells, region } = await this.loadRegion(query.unit);
    const selected = query.cells === null ? null : new Set(query.cells);
    // Anomalies use every year as reference, so the range is applied last.
    return inRange(aggregateCalendar(cells, region, selected), query.start, query.end);
  }

  earlyWarning(): Promise<EarlyWarning | null> {
    return getOptionalStaticJson<EarlyWarning>(`${this.baseUrl}/early_warning.json`);
  }

  forecast(): Promise<Forecast | null> {
    return getOptionalStaticJson<Forecast>(`${this.baseUrl}/forecast.json`);
  }
}
