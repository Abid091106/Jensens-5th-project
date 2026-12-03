// Server side of the aircraft data: loads public/data/aircraft.json with fs and answers
// "what did the aircraft data say around this point, as far as was knowable at this moment".
// Owned by the Data workstream. Do not import this file in the browser; use aircraft-core.ts there.

import fs from "node:fs";
import path from "node:path";
import { RULE } from "../config/rule";
import type { AircraftData, AircraftEvidence } from "./types";
import { AIRCRAFT_SOURCE, areaStatsFrom } from "./aircraft-core";

const AIRCRAFT_FILE = path.join(process.cwd(), "public", "data", "aircraft.json");

interface Loaded {
  mtimeMs: number;
  data: AircraftData;
  /** knowable_from as epoch milliseconds, same order as data.days */
  knowableMs: number[];
}

let loaded: Loaded | null = null;

function validate(a: AircraftData): void {
  const n = a.days?.length;
  if (!Array.isArray(a.days) || n === 0) throw new Error("aircraft.json has no days");
  const perDay: [string, unknown[]][] = [
    ["knowable_from", a.knowable_from],
    ["good", a.good],
    ["bad", a.bad],
    ["box_hot", a.box_hot],
    ["box_observed", a.box_observed],
  ];
  for (const [name, arr] of perDay) {
    if (!Array.isArray(arr) || arr.length !== n) {
      throw new Error(`aircraft.json: ${name} must have one entry per day (${n})`);
    }
  }
  if (!Array.isArray(a.hexes) || a.hexes.length === 0) throw new Error("aircraft.json has no hexes");
  for (let d = 0; d < n; d++) {
    if (a.good[d].length !== a.hexes.length || a.bad[d].length !== a.hexes.length) {
      throw new Error(`aircraft.json: day ${a.days[d]} does not have one count per hex`);
    }
  }
}

function load(): Loaded {
  // The file is read once and kept in memory. It is read again only if the build script rewrote it.
  const mtimeMs = fs.statSync(AIRCRAFT_FILE).mtimeMs;
  if (loaded && loaded.mtimeMs === mtimeMs) return loaded;
  const data = JSON.parse(fs.readFileSync(AIRCRAFT_FILE, "utf8")) as AircraftData;
  validate(data);
  const knowableMs = data.knowable_from.map((iso, i) => {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) throw new Error(`aircraft.json: bad knowable_from for ${data.days[i]}: ${iso}`);
    return ms;
  });
  loaded = { mtimeMs, data, knowableMs };
  return loaded;
}

export function loadAircraft(): AircraftData {
  return load().data;
}

/** index of the newest day whose file was published at or before `at`; null if none */
export function latestKnowableDay(at: Date): number | null {
  const atMs = at.getTime();
  if (Number.isNaN(atMs)) throw new RangeError("latestKnowableDay: invalid date");
  const { knowableMs } = load();
  for (let i = knowableMs.length - 1; i >= 0; i--) {
    if (knowableMs[i] <= atMs) return i;
  }
  return null;
}

/** Area statistics for the newest day that was knowable at `at`. */
export function areaStats(lat: number, lon: number, at: Date): AircraftEvidence {
  const dayIndex = latestKnowableDay(at);
  if (dayIndex === null) {
    return {
      level: "LOW_COVERAGE",
      day: null,
      knowable_from: null,
      hot_cells: 0,
      cells_with_data: 0,
      normal_mean: 0,
      normal_sd: 0,
      alarm_threshold: RULE.MIN_HOT_CELLS,
      radius_km: RULE.AREA_RADIUS_KM,
      source: AIRCRAFT_SOURCE,
    };
  }
  return areaStatsFrom(load().data, lat, lon, dayIndex);
}
