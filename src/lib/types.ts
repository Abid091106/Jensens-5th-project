// Shared types: the JSON contract from blueprint.md §6.

export type Severity = "NONE" | "LOW" | "MODERATE" | "SEVERE";
export type SpaceRisk = "LOW" | "ELEVATED" | "HIGH";
export type Verdict =
  | "SUSPECTED_EW_JAMMING"
  | "MIXED"
  | "NATURAL_RISK"
  | "NO_KNOWN_ISSUES";

export interface SourceRef {
  type: "NOTAM" | "agency" | "news";
  title: string;
  url: string;
  snippet: string;
  published_at?: string;
  retrieved_at: string;
}

export interface RegionState {
  id: string;
  region: string;
  center: { lat: number; lon: number };
  reported_interference: Severity;
  space_weather_risk: SpaceRisk;
  aurora_max: number; // OVATION value (0-100) inside the region box
  verdict: Verdict;
  data_coverage: "OK" | "LOW";
  sources: SourceRef[];
}

export interface FlightSite {
  id: string;
  name: string;
  lat: number;
  lon: number;
  region_id: string;
  verdict: Verdict;
  placeholder: true;
}

export interface SpaceWeather {
  source: string;
  model: string;
  observed_at: string | null;
  solar_wind_kms: number | null;
  density_cm3: number | null;
  by_nt: number | null;
  bz_nt: number | null;
  bt_nt: number | null;
  alfven_speed_kms: number | null;
  newell_coupling: number | null;
  kp: number | null;
  risk_proxy_label: string;
  /** Recent history for sparklines (oldest first, ~40 points each). */
  history: { speed: number[]; bz: number[]; kp: number[] };
  ok: boolean;
  error?: string;
}

export interface AuroraPoint {
  lon: number;
  lat: number;
  value: number;
}

export interface IntegrityState {
  generated_at: string;
  data_mode: "LIVE" | "SYNTHETIC_DEMO";
  evidence_source: string;
  space_weather: SpaceWeather;
  aurora_grid: AuroraPoint[];
  regions: RegionState[];
  flight_sites: FlightSite[];
  replay: { mode: "LIVE" | "TIME_MACHINE"; as_of: string | null };
  warnings: string[];
}
