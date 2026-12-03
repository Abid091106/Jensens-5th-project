// Geomagnetic activity ("the sun"). Server only.
// History: the GFZ Kp values in public/data/sun.json. Live: NOAA SWPC, cached in memory.
// If a live source fails this throws; the caller refunds the customer. No value is ever made up.
// Two more live feeds are optional evidence: the Geospace model Kp forecast and the solar wind at L1.
// If one of those fails or is malformed, its field is left out and nothing throws.
// Owned by the Data workstream.

import fs from "node:fs";
import path from "node:path";
import { RULE } from "../config/rule";
import { APP } from "../config/app";
import type { SunData, SunEvidence, SunLevel } from "./types";
import { auroraEdgeLatitude, geomagneticLatitude } from "./geomag";

const SUN_FILE = path.join(process.cwd(), "public", "data", "sun.json");
const NOAA_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";
const NOAA_OVATION_URL = "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json";
const NOAA_SOURCE = "NOAA SWPC planetary K index and OVATION aurora map";
/** Kp predicted minute by minute for roughly the next 40 minutes. */
const NOAA_KP_FORECAST_URL = "https://services.swpc.noaa.gov/json/geospace/geospace_pred_est_kp_1_hour.json";
const FORECAST_SOURCE = "NOAA SWPC Geospace model (University of Michigan SWMF, magnetohydrodynamic)";
/** One-minute plasma (speed, density) and magnetic field rows from the spacecraft at L1, last 24 hours. */
const NOAA_WIND_URL = "https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json";
const NOAA_MAG_URL = "https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json";
const SOLAR_WIND_SOURCE = "NOAA SWPC real-time solar wind at L1";

// Physical constants for the solar wind figures.
/** Vacuum permeability mu0, T m / A. */
const MU0 = 4 * Math.PI * 1e-7;
/** Proton mass m_p, kg. */
const PROTON_MASS_KG = 1.67262192e-27;
/** Distance from the L1 point to Earth, km. */
const L1_DISTANCE_KM = 1.5e6;
/** Unit conversions. */
const TESLA_PER_NT = 1e-9;
const PER_M3_PER_CM3 = 1e6;
const M_PER_KM = 1_000;
const SECONDS_PER_MINUTE = 60;
const MINUTE_MS = 60_000;

/** A magnetic field row is paired with a plasma row only if their times are at most this far apart. */
const SOLAR_WIND_PAIR_MINUTES = 2;
/**
 * A solar wind measurement older than this is not reported.
 * It is about the travel time from L1 to Earth: wind measured earlier has already arrived.
 */
const SOLAR_WIND_MAX_AGE_MINUTES = 60;
/** Decimals kept in the solar wind evidence. */
const SOLAR_WIND_DECIMALS = { speed: 0, density: 1, field: 1, alfven: 0, mach: 1, lead: 0, angle: 0, coupling: 0 } as const;
/**
 * Exponents of the Newell et al. (2007) coupling function, the rate at which the solar wind opens
 * magnetic flux at Earth's magnetopause: dPhi/dt = v^(4/3) x B_T^(2/3) x sin^(8/3)(theta / 2).
 */
const NEWELL = { SPEED: 4 / 3, FIELD: 2 / 3, SINE: 8 / 3 } as const;
const DEG_PER_RAD = 180 / Math.PI;
const FULL_TURN_DEG = 360;

/** Kp is published for 3-hour intervals; `t` is the start of the interval. */
const KP_INTERVAL_HOURS = 3;
const HOUR_MS = 3_600_000;
/** A live source that takes longer than this counts as failed. */
const FETCH_TIMEOUT_MS = 8_000;
/** /api/sun/live lists aurora map points at or above this value (the map scale is 0-100). */
const OVATION_MIN_VALUE = 2;
/** Decimals kept for Kp in returned evidence. */
const KP_DECIMALS = 2;
/** Decimals kept on geomagnetic latitudes in an answer. */
const GEOMAGNETIC_DECIMALS = 1;
/** The NOAA aurora map is a 1-degree grid: longitude 0..359, latitude -90..90. */
const OVATION_LONS = 360;
const OVATION_LATS = 181;

interface KpRow {
  /** start of the 3-hour interval, epoch milliseconds */
  t: number;
  kp: number;
}

function round(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

/**
 * Highest Kp among the 3-hour intervals that ended in the KP_LOOKBACK_HOURS hours up to `at`.
 * Only intervals that had ended by `at` count: an interval still running at `at` was not yet knowable.
 * On a tie the most recent interval is reported.
 */
function highestKp(rows: KpRow[], at: Date, what: string): { kp: number; kp_time: string } {
  const atMs = at.getTime();
  if (Number.isNaN(atMs)) throw new RangeError("sunAt: invalid date");
  const fromMs = atMs - RULE.KP_LOOKBACK_HOURS * HOUR_MS;
  let best: KpRow | null = null;
  for (const row of rows) {
    const end = row.t + KP_INTERVAL_HOURS * HOUR_MS;
    if (end <= fromMs || end > atMs) continue;
    if (!best || row.kp > best.kp || (row.kp === best.kp && row.t > best.t)) best = row;
  }
  if (!best) {
    throw new Error(
      `${what}: no Kp value for the ${RULE.KP_LOOKBACK_HOURS} hours up to ${at.toISOString()}`,
    );
  }
  return { kp: best.kp, kp_time: new Date(best.t).toISOString() };
}

function levelOf(kp: number): SunLevel {
  return kp >= RULE.KP_ACTIVE ? "ACTIVE" : "QUIET";
}

// ---------- history ----------

let history: { mtimeMs: number; source: string; rows: KpRow[] } | null = null;

function loadHistory(): { source: string; rows: KpRow[] } {
  const mtimeMs = fs.statSync(SUN_FILE).mtimeMs;
  if (history && history.mtimeMs === mtimeMs) return history;
  const data = JSON.parse(fs.readFileSync(SUN_FILE, "utf8")) as SunData;
  if (!Array.isArray(data.kp3h) || data.kp3h.length === 0) throw new Error("sun.json has no Kp rows");
  const rows = data.kp3h.map((r) => {
    const t = Date.parse(r.t);
    if (Number.isNaN(t) || !Number.isFinite(r.kp)) throw new Error(`sun.json: bad row ${JSON.stringify(r)}`);
    return { t, kp: r.kp };
  });
  history = { mtimeMs, source: data.source, rows };
  return history;
}

// ---------- live ----------

async function fetchJson(url: string, what: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return res.json();
}

/** Keeps one value for APP.SUN_CACHE_MINUTES and shares one request between concurrent callers. */
function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let value: { at: number; v: T } | null = null;
  let inflight: Promise<T> | null = null;
  return () => {
    if (value && Date.now() - value.at < APP.SUN_CACHE_MINUTES * 60_000) return Promise.resolve(value.v);
    if (!inflight) {
      inflight = load()
        .then((v) => {
          value = { at: Date.now(), v };
          return v;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };
}

function parseNoaaTime(tag: unknown): number {
  if (typeof tag !== "string") return NaN;
  const iso = tag.trim().replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}

/** NOAA has served this product both as objects and as rows under a header row; both are read. */
function parseNoaaKp(raw: unknown): KpRow[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("NOAA Kp: unexpected reply");
  const rows: KpRow[] = [];
  if (Array.isArray(raw[0])) {
    const header = (raw[0] as unknown[]).map((h) => String(h).toLowerCase());
    const ti = header.indexOf("time_tag");
    const ki = header.indexOf("kp");
    if (ti < 0 || ki < 0) throw new Error("NOAA Kp: time_tag or Kp column not found");
    for (const r of raw.slice(1) as unknown[][]) rows.push({ t: parseNoaaTime(r[ti]), kp: Number(r[ki]) });
  } else {
    for (const r of raw as Record<string, unknown>[]) {
      rows.push({ t: parseNoaaTime(r.time_tag), kp: Number(r.Kp ?? r.kp) });
    }
  }
  for (const r of rows) {
    if (Number.isNaN(r.t) || !Number.isFinite(r.kp) || r.kp < 0) {
      throw new Error("NOAA Kp: a row has no readable time or value");
    }
  }
  return rows;
}

interface Ovation {
  observed_at: string;
  /** value 0-100 at [lon 0..359][lat -90..90], index lon * OVATION_LATS + (lat + 90) */
  grid: Int16Array;
}

function parseOvation(raw: unknown): Ovation {
  const o = raw as { coordinates?: unknown; ["Observation Time"]?: unknown };
  if (!o || !Array.isArray(o.coordinates)) throw new Error("NOAA aurora map: unexpected reply");
  const grid = new Int16Array(OVATION_LONS * OVATION_LATS).fill(-1);
  for (const c of o.coordinates as unknown[]) {
    const [lon, lat, v] = c as number[];
    if (
      !Number.isInteger(lon) || !Number.isInteger(lat) || !Number.isFinite(v) ||
      lon < 0 || lon >= OVATION_LONS || lat < -90 || lat > 90
    ) {
      throw new Error("NOAA aurora map: a point is outside the expected 1-degree grid");
    }
    grid[lon * OVATION_LATS + (lat + 90)] = v;
  }
  if (grid.includes(-1)) throw new Error("NOAA aurora map: the grid is incomplete");
  return { observed_at: String(o["Observation Time"] ?? ""), grid };
}

const liveKpRows = cached(async () => parseNoaaKp(await fetchJson(NOAA_KP_URL, "NOAA Kp")));
const liveOvation = cached(async () => parseOvation(await fetchJson(NOAA_OVATION_URL, "NOAA aurora map")));

// ---------- live, optional evidence ----------

type Forecast = NonNullable<SunEvidence["forecast"]>;
type SolarWind = NonNullable<SunEvidence["solar_wind"]>;

/**
 * For optional evidence. A feed that fails or is malformed gives undefined and is logged; it never throws,
 * so a paid answer does not fail because of it. The undefined is kept for APP.SUN_CACHE_MINUTES like a value,
 * so a feed that is down is asked once per cache period and not on every answer.
 */
function optional<T>(what: string, load: () => Promise<T>): () => Promise<T | undefined> {
  return cached(async () => {
    try {
      return await load();
    } catch (e) {
      console.warn(`${what} is unavailable and is left out: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  });
}

interface ForecastRow {
  /** the minute the prediction is for, epoch milliseconds */
  t: number;
  k: number;
}

/** Rows of { model_prediction_time, k }, one per minute. Any unreadable row makes the whole file malformed. */
function parseKpForecast(raw: unknown): ForecastRow[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("unexpected reply");
  return (raw as unknown[]).map((r) => {
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    const t = parseNoaaTime(o.model_prediction_time);
    const k = o.k;
    if (Number.isNaN(t) || typeof k !== "number" || !Number.isFinite(k) || k < 0) {
      throw new Error("a row has no readable time or value");
    }
    return { t, k };
  });
}

/**
 * The highest Kp the model predicts for a time later than `now`, and when. On a tie the earliest time is reported.
 * Undefined when the file holds no prediction later than `now`.
 */
function forecastAfter(rows: ForecastRow[], now: Date): Forecast | undefined {
  const nowMs = now.getTime();
  let best: ForecastRow | null = null;
  let last = -Infinity;
  for (const row of rows) {
    if (row.t > last) last = row.t;
    if (row.t <= nowMs) continue;
    if (!best || row.k > best.k || (row.k === best.k && row.t < best.t)) best = row;
  }
  if (!best) return undefined;
  return {
    kp_max: round(best.k, KP_DECIMALS),
    at: new Date(best.t).toISOString(),
    until: new Date(last).toISOString(),
    source: FORECAST_SOURCE,
  };
}

interface WindRow {
  t: number;
  spacecraft: string;
  active: boolean;
  /** km/s */
  speed: number;
  /** protons per cm3 */
  density: number;
}

interface MagRow {
  t: number;
  spacecraft: string;
  /** total field, nT */
  bt: number;
  /** north-south component (GSM), nT */
  bz: number;
  /** dawn-dusk component (GSM), nT */
  by: number;
}

function isPositive(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x) && x > 0;
}

/** The rows of a real-time solar wind file as objects. */
function rtswRows(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("unexpected reply");
  return (raw as unknown[]).filter((r) => typeof r === "object" && r !== null) as Record<string, unknown>[];
}

/**
 * Usable plasma rows. These files often carry rows whose numbers are null (seen on the newest row
 * of the active spacecraft); such rows are skipped, they are not errors.
 */
function parseWind(raw: unknown): WindRow[] {
  const rows: WindRow[] = [];
  for (const r of rtswRows(raw)) {
    const t = parseNoaaTime(r.time_tag);
    if (Number.isNaN(t) || typeof r.source !== "string") continue;
    if (!isPositive(r.proton_speed) || !isPositive(r.proton_density)) continue;
    rows.push({ t, spacecraft: r.source, active: r.active === true, speed: r.proton_speed, density: r.proton_density });
  }
  return rows;
}

/** Usable magnetic field rows; rows with null numbers are skipped. */
function parseMag(raw: unknown): MagRow[] {
  const rows: MagRow[] = [];
  for (const r of rtswRows(raw)) {
    const t = parseNoaaTime(r.time_tag);
    if (Number.isNaN(t) || typeof r.source !== "string") continue;
    if (!isPositive(r.bt) || typeof r.bz_gsm !== "number" || !Number.isFinite(r.bz_gsm)) continue;
    if (typeof r.by_gsm !== "number" || !Number.isFinite(r.by_gsm)) continue;
    rows.push({ t, spacecraft: r.source, bt: r.bt, bz: r.bz_gsm, by: r.by_gsm });
  }
  return rows;
}

/**
 * Which rows are used. Each file holds one row per minute for several spacecraft (on 3 Dec 2026: SOLAR1,
 * ACE and IMAP), and NOAA marks the one it currently uses for operations with `active: true`.
 *
 * Chosen: the newest plasma row with real numbers from the active spacecraft, paired with the magnetic
 * field row from the same spacecraft nearest to it in time. If the active spacecraft has no such pair
 * in the last SOLAR_WIND_MAX_AGE_MINUTES, the newest pair from any spacecraft is used instead.
 *
 * Why: the spacecraft do not agree with each other (at the same minute their densities differed by a
 * factor of two), so the Alfven speed needs the field and the density from one spacecraft at one time,
 * and the active one is NOAA's own choice. The newest row of the active spacecraft is often null and its
 * last real row can be several minutes older than another spacecraft's; the active one is still preferred.
 * `overall_quality` was 0 on every row of both files, so it is not used to choose.
 */
function pickSolarWind(wind: WindRow[], mag: MagRow[], nowMs: number): { w: WindRow; m: MagRow } | null {
  const oldest = nowMs - SOLAR_WIND_MAX_AGE_MINUTES * MINUTE_MS;
  const maxGap = SOLAR_WIND_PAIR_MINUTES * MINUTE_MS;
  // The files arrive newest first; sorted here so the choice does not depend on that.
  const recent = wind.filter((w) => w.t >= oldest).sort((a, b) => b.t - a.t);
  for (const activeOnly of [true, false]) {
    for (const w of recent) {
      if (activeOnly && !w.active) continue;
      let nearest: MagRow | null = null;
      for (const m of mag) {
        if (m.spacecraft !== w.spacecraft) continue;
        const gap = Math.abs(m.t - w.t);
        if (gap <= maxGap && (!nearest || gap < Math.abs(nearest.t - w.t))) nearest = m;
      }
      if (nearest) return { w, m: nearest };
    }
  }
  return null;
}

/** The derived figures are computed from the measured values and rounded last. */
function solarWindFrom(w: WindRow, m: MagRow): SolarWind {
  // Alfven speed B / sqrt(mu0 * n * m_p). B in tesla and n in m^-3 give m/s, converted here to km/s.
  const alfvenKms =
    (m.bt * TESLA_PER_NT) / Math.sqrt(MU0 * w.density * PER_M3_PER_CM3 * PROTON_MASS_KG) / M_PER_KM;
  // Transverse field: the part of the field at right angles to the Sun-Earth line.
  const transverse = Math.hypot(m.by, m.bz);
  // Clock angle: the direction of the transverse field, 0 = north, 180 = south.
  const clockRad = Math.atan2(m.by, m.bz);
  const clockDeg = (clockRad * DEG_PER_RAD + FULL_TURN_DEG) % FULL_TURN_DEG;
  // Newell coupling function, v in km/s and B_T in nT (the function's own units).
  const coupling =
    Math.pow(w.speed, NEWELL.SPEED) *
    Math.pow(transverse, NEWELL.FIELD) *
    Math.pow(Math.abs(Math.sin(clockRad / 2)), NEWELL.SINE);
  const d = SOLAR_WIND_DECIMALS;
  return {
    time: new Date(w.t).toISOString(),
    speed_kms: round(w.speed, d.speed),
    density_cm3: round(w.density, d.density),
    bt_nt: round(m.bt, d.field),
    bz_nt: round(m.bz, d.field),
    by_nt: round(m.by, d.field),
    b_transverse_nt: round(transverse, d.field),
    clock_angle_deg: round(clockDeg, d.angle),
    flux_opening_rate: round(coupling, d.coupling),
    alfven_kms: round(alfvenKms, d.alfven),
    alfven_mach: round(w.speed / alfvenKms, d.mach),
    lead_minutes: round(L1_DISTANCE_KM / w.speed / SECONDS_PER_MINUTE, d.lead),
    source: SOLAR_WIND_SOURCE,
  };
}

const liveKpForecastRows = optional("NOAA Geospace Kp forecast", async () =>
  parseKpForecast(await fetchJson(NOAA_KP_FORECAST_URL, "NOAA Geospace Kp forecast")),
);

const liveSolarWind = optional("NOAA solar wind", async () => {
  const [wind, mag] = await Promise.all([
    fetchJson(NOAA_WIND_URL, "NOAA solar wind plasma"),
    fetchJson(NOAA_MAG_URL, "NOAA solar wind magnetic field"),
  ]);
  const pair = pickSolarWind(parseWind(wind), parseMag(mag), Date.now());
  if (!pair) {
    throw new Error(
      `no spacecraft has a plasma row and a magnetic field row from the last ${SOLAR_WIND_MAX_AGE_MINUTES} minutes`,
    );
  }
  return solarWindFrom(pair.w, pair.m);
});

/** Aurora map value (0-100) at the grid point nearest to lat, lon. */
function ovationAt(o: Ovation, lat: number, lon: number): number {
  const latI = Math.round(lat);
  const lonI = ((Math.round(lon) % OVATION_LONS) + OVATION_LONS) % OVATION_LONS;
  return o.grid[lonI * OVATION_LATS + (latI + 90)];
}

/** Whether the point is in the aurora zone, by the model chosen in config/rule.ts. */
function auroraZone(
  lat: number,
  lon: number,
  kp: number,
): Pick<SunEvidence, "in_aurora_zone" | "geomagnetic_lat" | "aurora_edge_lat"> {
  const geomagnetic_lat = round(geomagneticLatitude(lat, lon), GEOMAGNETIC_DECIMALS);
  if (RULE.AURORA_ZONE_MODEL === "fixed_latitude") {
    return { in_aurora_zone: lat >= RULE.AURORA_ZONE_MIN_LAT, geomagnetic_lat };
  }
  const aurora_edge_lat = round(auroraEdgeLatitude(kp), GEOMAGNETIC_DECIMALS);
  return { in_aurora_zone: geomagnetic_lat >= aurora_edge_lat, geomagnetic_lat, aurora_edge_lat };
}

// ---------- exports ----------

/** live=true reads NOAA now (cached); live=false reads the Kp history at `at` */
export async function sunAt(at: Date, lat: number, lon: number, live: boolean): Promise<SunEvidence> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    throw new RangeError(`sunAt: bad point ${lat}, ${lon}`);
  }
  if (!live) {
    const h = loadHistory();
    const { kp, kp_time } = highestKp(h.rows, at, "Kp history");
    return { level: levelOf(kp), kp: round(kp, KP_DECIMALS), kp_time, ...auroraZone(lat, lon, kp), source: h.source };
  }

  const [rows, ovation, forecastRows, solar_wind] = await Promise.all([
    liveKpRows(),
    liveOvation(),
    liveKpForecastRows(),
    liveSolarWind(),
  ]);
  const { kp, kp_time } = highestKp(rows, at, "NOAA Kp");
  const forecast = forecastRows && forecastAfter(forecastRows, at);
  const forecastActive =
    RULE.KP_FORECAST_COUNTS && forecast !== undefined && forecast.kp_max >= RULE.KP_ACTIVE;
  return {
    level: forecastActive ? "ACTIVE" : levelOf(kp),
    kp: round(kp, KP_DECIMALS),
    kp_time,
    // When the forecast is what makes the sun active, the aurora's edge is placed for the forecast Kp.
    ...auroraZone(lat, lon, forecastActive && forecast ? Math.max(kp, forecast.kp_max) : kp),
    ovation: ovationAt(ovation, lat, lon),
    ...(forecast && { forecast }),
    ...(solar_wind && { solar_wind }),
    source: NOAA_SOURCE,
  };
}

export interface LiveSunBox {
  /** highest Kp in the lookback window ending now, as used by sunAt in live mode */
  kp: number;
  kp_time: string;
  /** aurora map points inside RULE.BOX with value >= OVATION_MIN_VALUE */
  ovation: { lat: number; lon: number; v: number }[];
  /** when NOAA says the aurora map was observed */
  ovation_time: string;
  /** the Geospace model Kp forecast, as in SunEvidence; left out when that feed fails or has no future row */
  forecast?: SunEvidence["forecast"];
  /** the solar wind at L1, as in SunEvidence; left out when those feeds fail */
  solar_wind?: SunEvidence["solar_wind"];
  source: string;
}

/**
 * What GET /api/sun/live returns. Throws if the Kp or the aurora map source fails.
 * The forecast and the solar wind are optional and are left out if their feeds fail.
 */
export async function liveSunBox(): Promise<LiveSunBox> {
  const [rows, o, forecastRows, solar_wind] = await Promise.all([
    liveKpRows(),
    liveOvation(),
    liveKpForecastRows(),
    liveSolarWind(),
  ]);
  const now = new Date();
  const { kp, kp_time } = highestKp(rows, now, "NOAA Kp");
  const forecast = forecastRows && forecastAfter(forecastRows, now);
  const { south, north, west, east } = RULE.BOX;
  const ovation: { lat: number; lon: number; v: number }[] = [];
  for (let lonI = 0; lonI < OVATION_LONS; lonI++) {
    const lon = lonI > 180 ? lonI - OVATION_LONS : lonI;
    if (lon < west || lon > east) continue;
    for (let lat = Math.ceil(south); lat <= Math.floor(north); lat++) {
      const v = o.grid[lonI * OVATION_LATS + (lat + 90)];
      if (v >= OVATION_MIN_VALUE) ovation.push({ lat, lon, v });
    }
  }
  return {
    kp: round(kp, KP_DECIMALS),
    kp_time,
    ovation,
    ovation_time: o.observed_at,
    ...(forecast && { forecast }),
    ...(solar_wind && { solar_wind }),
    source: NOAA_SOURCE,
  };
}
