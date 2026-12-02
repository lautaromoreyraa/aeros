export interface GlobalPreset {
  id: string;
  labelEn: string;
  labelEs: string;
  longitude: number;
  latitude: number;
  zoom: number;
  harmonized?: boolean;
  fitsRegion?: boolean;
}

export const GLOBAL_PRESETS: readonly GlobalPreset[] = [
  { id: "world", labelEn: "World", labelEs: "Mundo", longitude: -18, latitude: 10, zoom: 1.6 },
  { id: "gran-chaco", labelEn: "Gran Chaco", labelEs: "Gran Chaco", longitude: -60.5, latitude: -24.5, zoom: 5.2, harmonized: true, fitsRegion: true },
  { id: "amazon", labelEn: "Amazon", labelEs: "Amazonas", longitude: -60, latitude: -6, zoom: 4.5 },
  { id: "california", labelEn: "Western US", labelEs: "Oeste EE. UU.", longitude: -120, latitude: 37, zoom: 5.2 },
  { id: "mediterranean", labelEn: "Mediterranean", labelEs: "Mediterráneo", longitude: 14, latitude: 40, zoom: 4.5 },
  { id: "africa", labelEn: "Central Africa", labelEs: "África Central", longitude: 21, latitude: -2, zoom: 4.4 },
  { id: "se-asia", labelEn: "SE Asia", labelEs: "Sudeste Asiático", longitude: 102, latitude: 15, zoom: 4.6 },
  { id: "australia", labelEn: "Australia", labelEs: "Australia", longitude: 134, latitude: -24, zoom: 4.2 },
];
