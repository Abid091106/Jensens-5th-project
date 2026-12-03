// Aircraft navigation-accuracy statistics. Pure: no fs, no network, safe in the browser.
// Every threshold comes from config/rule.ts. Owned by the Data workstream.

import { RULE } from "../config/rule";
import type { AircraftData, AircraftEvidence, AircraftLevel } from "./types";

/**
 * With fewer previous days than this the baseline is reported as mean 0 and sd 0.
 * The team's to set. It lives here because config/rule.ts has no entry for it yet.
 */
export const MIN_BASELINE_DAYS = 5;

/** Mean Earth radius used by the haversine distance. */
const EARTH_RADIUS_KM = 6371.0088;
/** Points are rounded to this many decimals (about 100 m) before the neighbour list is looked up. */
const POINT_KEY_DECIMALS = 3;
/** The neighbour memo is emptied when it holds this many points. */
const NEIGHBOUR_MEMO_MAX = 5000;
/** Decimals kept for the mean and sd in returned evidence. */
const EVIDENCE_DECIMALS = 1;
/** Guards ceil() against floating-point noise such as 5.000000001. */
const CEIL_EPSILON = 1e-9;
const KM_PER_DEGREE_LAT = (Math.PI * EARTH_RADIUS_KM) / 180;

export const AIRCRAFT_SOURCE = "GPSJAM (gpsjam.org), daily H3 resolution-4 files";

/** A cell counts only when enough aircraft crossed it that day. */
export function isObserved(good: number, bad: number): boolean {
  return good + bad >= RULE.MIN_AIRCRAFT;
}

/** Observed, and more than HOT_SHARE of its aircraft reported poor accuracy. */
export function isHot(good: number, bad: number): boolean {
  const total = good + bad;
  return total >= RULE.MIN_AIRCRAFT && bad / total > RULE.HOT_SHARE;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

function roundTo(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

const neighbourMemo = new WeakMap<AircraftData, Map<string, number[]>>();

/** Indexes into `a.hexes` of the cells whose centre is within `radiusKm` of the (rounded) point. */
function neighbours(a: AircraftData, lat: number, lon: number, radiusKm: number): number[] {
  let perData = neighbourMemo.get(a);
  if (!perData) {
    perData = new Map();
    neighbourMemo.set(a, perData);
  }
  const rLat = roundTo(lat, POINT_KEY_DECIMALS);
  const rLon = roundTo(lon, POINT_KEY_DECIMALS);
  const key = `${radiusKm}|${rLat}|${rLon}`;
  const hit = perData.get(key);
  if (hit) return hit;

  const maxDLat = radiusKm / KM_PER_DEGREE_LAT;
  const list: number[] = [];
  for (let i = 0; i < a.hexes.length; i++) {
    const h = a.hexes[i];
    if (Math.abs(h.lat - rLat) > maxDLat) continue;
    if (haversineKm(rLat, rLon, h.lat, h.lon) <= radiusKm) list.push(i);
  }
  if (perData.size >= NEIGHBOUR_MEMO_MAX) perData.clear();
  perData.set(key, list);
  return list;
}

function countHot(a: AircraftData, cells: number[], dayIndex: number): number {
  const good = a.good[dayIndex];
  const bad = a.bad[dayIndex];
  let n = 0;
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k];
    if (isHot(good[i], bad[i])) n++;
  }
  return n;
}

function countObserved(a: AircraftData, cells: number[], dayIndex: number): number {
  const good = a.good[dayIndex];
  const bad = a.bad[dayIndex];
  let n = 0;
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k];
    if (isObserved(good[i], bad[i])) n++;
  }
  return n;
}

/** Mean and sample standard deviation; both 0 when there are fewer than MIN_BASELINE_DAYS values. */
function meanAndSd(values: number[]): { mean: number; sd: number } {
  const n = values.length;
  if (n < MIN_BASELINE_DAYS) return { mean: 0, sd: 0 };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  let ss = 0;
  for (const v of values) ss += (v - mean) ** 2;
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  return { mean, sd };
}

function checkDayIndex(a: AircraftData, dayIndex: number): void {
  if (!Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex >= a.days.length) {
    throw new RangeError(`dayIndex ${dayIndex} is outside 0..${a.days.length - 1}`);
  }
}

/**
 * The same calculation as `areaStatsFrom` with the radius given by the caller.
 * Used to compare radii without changing config/rule.ts.
 */
export function areaStatsAtRadius(
  a: AircraftData,
  lat: number,
  lon: number,
  dayIndex: number,
  radiusKm: number,
): AircraftEvidence {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new RangeError(`lat and lon must be finite numbers, got ${lat}, ${lon}`);
  }
  if (!(radiusKm > 0)) throw new RangeError(`radiusKm must be positive, got ${radiusKm}`);
  checkDayIndex(a, dayIndex);

  const cells = neighbours(a, lat, lon, radiusKm);
  const hot_cells = countHot(a, cells, dayIndex);
  const cells_with_data = countObserved(a, cells, dayIndex);

  const previous: number[] = [];
  for (let d = Math.max(0, dayIndex - RULE.BASELINE_DAYS); d < dayIndex; d++) {
    previous.push(countHot(a, cells, d));
  }
  const { mean, sd } = meanAndSd(previous);
  const alarm_threshold = Math.max(
    RULE.MIN_HOT_CELLS,
    Math.ceil(mean + RULE.ALARM_SD * sd - CEIL_EPSILON),
  );

  let level: AircraftLevel;
  if (cells_with_data < RULE.MIN_CELLS_FOR_COVERAGE) level = "LOW_COVERAGE";
  else if (hot_cells >= alarm_threshold) level = "ALARM";
  else level = "NORMAL";

  return {
    level,
    day: a.days[dayIndex],
    knowable_from: a.knowable_from[dayIndex],
    hot_cells,
    cells_with_data,
    normal_mean: roundTo(mean, EVIDENCE_DECIMALS),
    normal_sd: roundTo(sd, EVIDENCE_DECIMALS),
    alarm_threshold,
    radius_km: radiusKm,
    source: a.source,
  };
}

/** Hot cells, observed cells, baseline and level for the area around a point on one day. */
export function areaStatsFrom(
  a: AircraftData,
  lat: number,
  lon: number,
  dayIndex: number,
): AircraftEvidence {
  return areaStatsAtRadius(a, lat, lon, dayIndex, RULE.AREA_RADIUS_KM);
}

/**
 * Whole box: mean and sample sd of `box_hot` over the previous BASELINE_DAYS days
 * (fewer if the file starts later; 0 and 0 below MIN_BASELINE_DAYS). Rounded to 1 decimal.
 */
export function boxBaseline(a: AircraftData, dayIndex: number): { mean: number; sd: number } {
  checkDayIndex(a, dayIndex);
  const previous = a.box_hot.slice(Math.max(0, dayIndex - RULE.BASELINE_DAYS), dayIndex);
  const { mean, sd } = meanAndSd(previous);
  return { mean: roundTo(mean, EVIDENCE_DECIMALS), sd: roundTo(sd, EVIDENCE_DECIMALS) };
}
