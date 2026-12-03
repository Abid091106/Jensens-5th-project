// Downloads the GPSJAM daily files and writes public/data/aircraft.json (type AircraftData).
// Run from the project folder: npx tsx --env-file=.env.local scripts/build-aircraft.ts
// Owned by the Data workstream.

import fs from "node:fs";
import path from "node:path";
import { cellToLatLng, isValidCell } from "h3-js";
import { RULE } from "../config/rule";
import { APP } from "../config/app";
import type { AircraftData } from "../lib/types";
import { AIRCRAFT_SOURCE, isHot, isObserved } from "../lib/aircraft-core";

const MANIFEST_URL = "https://gpsjam.org/data/manifest.csv";
const dayUrl = (day: string) => `https://gpsjam.org/data/${day}-h3_4.csv`;
const RAW_DIR = path.join(process.cwd(), "data", "raw");
const META_FILE = path.join(RAW_DIR, "aircraft-meta.json");
const SAMPLE_DIR = path.join(process.cwd(), "..", "data samples (2 Dec)", "gpsjam_daily");
const OUT_FILE = path.join(process.cwd(), "public", "data", "aircraft.json");

const CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 60_000;
const FETCH_ATTEMPTS = 3;
/** When a file has no Last-Modified header, the day counts as knowable from the next day at this UTC hour. */
const FALLBACK_KNOWABLE_HOUR_UTC = 12;
const EXPECTED_HEADER = "hex,count_good_aircraft,count_bad_aircraft";
const COORD_DECIMALS = 4;
const SIZE_REPORT_BYTES = 1_500_000;
const DAY_MS = 86_400_000;

interface DayMeta {
  /** ISO time from the HTTP Last-Modified header, or null when the server sent none */
  last_modified: string | null;
  origin: "gpsjam" | "sample-copy";
  fetched_at: string;
}

function rawFile(day: string): string {
  return path.join(RAW_DIR, `${day}-h3_4.csv`);
}

function daysBetween(first: string, last: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${last}T00:00:00Z`);
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= end; t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function headerToIso(value: string | null): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`Unreadable Last-Modified header: ${value}`);
  return new Date(ms).toISOString();
}

async function fetchWithRetry(url: string, method: "GET" | "HEAD"): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { method, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

async function readManifest(): Promise<{ newest: string; suspect: Set<string> }> {
  const res = await fetchWithRetry(MANIFEST_URL, "GET");
  const lines = (await res.text()).trim().split(/\r?\n/);
  if (!lines[0].startsWith("date,")) throw new Error(`Unexpected manifest header: ${lines[0]}`);
  let newest = "";
  const suspect = new Set<string>();
  for (const line of lines.slice(1)) {
    const [date, isSuspect] = line.split(",");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Unexpected manifest row: ${line}`);
    if (date > newest) newest = date;
    if (isSuspect === "true") suspect.add(date);
  }
  if (!newest) throw new Error("Manifest lists no days");
  return { newest, suspect };
}

/** Makes sure the day's file is on disk and returns what is known about when it was published. */
async function ensureDay(day: string, known: DayMeta | undefined): Promise<DayMeta> {
  const file = rawFile(day);
  const onDisk = fs.existsSync(file);
  if (onDisk && known) return known;

  if (onDisk) {
    // File kept from an earlier run without its header: ask for the header only.
    const head = await fetchWithRetry(dayUrl(day), "HEAD");
    return {
      last_modified: headerToIso(head.headers.get("last-modified")),
      origin: "gpsjam",
      fetched_at: new Date().toISOString(),
    };
  }

  try {
    const res = await fetchWithRetry(dayUrl(day), "GET");
    const text = await res.text();
    if (text.split(/\r?\n/, 1)[0].trim() !== EXPECTED_HEADER) {
      throw new Error(`Unexpected header in ${day}: ${text.slice(0, 80)}`);
    }
    fs.writeFileSync(`${file}.part`, text);
    fs.renameSync(`${file}.part`, file);
    return {
      last_modified: headerToIso(res.headers.get("last-modified")),
      origin: "gpsjam",
      fetched_at: new Date().toISOString(),
    };
  } catch (e) {
    const sample = path.join(SAMPLE_DIR, `${day}-h3_4.csv`);
    if (!fs.existsSync(sample)) {
      throw new Error(`Could not download ${day} and there is no local sample copy: ${String(e)}`);
    }
    fs.copyFileSync(sample, file);
    console.warn(`  ${day}: download failed (${String(e)}); copied from the local samples`);
    return { last_modified: null, origin: "sample-copy", fetched_at: new Date().toISOString() };
  }
}

async function inPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

function fallbackKnowable(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`) + DAY_MS + FALLBACK_KNOWABLE_HOUR_UTC * 3_600_000;
  return new Date(t).toISOString();
}

function roundCoord(x: number): number {
  const f = 10 ** COORD_DECIMALS;
  return Math.round(x * f) / f;
}

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

  const { newest, suspect } = await readManifest();
  if (newest < APP.DISPLAY_START) {
    throw new Error(`Newest GPSJAM day ${newest} is before DISPLAY_START ${APP.DISPLAY_START}`);
  }
  const days = daysBetween(APP.DOWNLOAD_START, newest);
  console.log(`Manifest newest day: ${newest}. Days ${days[0]} to ${newest}: ${days.length}`);

  const meta: Record<string, DayMeta> = fs.existsSync(META_FILE)
    ? JSON.parse(fs.readFileSync(META_FILE, "utf8"))
    : {};
  const metas = await inPool(days, CONCURRENCY, (day) => ensureDay(day, meta[day]));
  days.forEach((day, i) => (meta[day] = metas[i]));
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 1));

  // Which hexes are in the box: decided once per hex from its centre.
  const { south, north, west, east } = RULE.BOX;
  const centre = new Map<string, { lat: number; lon: number } | null>();
  function boxCentre(hex: string): { lat: number; lon: number } | null {
    let c = centre.get(hex);
    if (c === undefined) {
      if (!isValidCell(hex)) throw new Error(`Not an H3 cell: ${hex}`);
      const [lat, lon] = cellToLatLng(hex);
      c = lat >= south && lat <= north && lon >= west && lon <= east ? { lat, lon } : null;
      centre.set(hex, c);
    }
    return c;
  }

  const perDay: Map<string, [number, number]>[] = [];
  const box_hot: number[] = [];
  const box_observed: number[] = [];
  const everObserved = new Set<string>();

  for (const day of days) {
    const lines = fs.readFileSync(rawFile(day), "utf8").split(/\r?\n/);
    if (lines[0].trim() !== EXPECTED_HEADER) throw new Error(`Unexpected header in ${day}: ${lines[0]}`);
    const cells = new Map<string, [number, number]>();
    let hot = 0;
    let observed = 0;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line === "") continue;
      const parts = line.split(",");
      if (parts.length !== 3) throw new Error(`${day} line ${i + 1}: expected 3 columns: ${line}`);
      const hex = parts[0];
      const good = Number(parts[1]);
      const bad = Number(parts[2]);
      if (!Number.isInteger(good) || !Number.isInteger(bad) || good < 0 || bad < 0) {
        throw new Error(`${day} line ${i + 1}: bad counts: ${line}`);
      }
      if (!boxCentre(hex)) continue;
      if (cells.has(hex)) throw new Error(`${day}: hex ${hex} appears twice`);
      cells.set(hex, [good, bad]);
      if (isObserved(good, bad)) {
        observed++;
        everObserved.add(hex);
        if (isHot(good, bad)) hot++;
      }
    }
    if (cells.size === 0) throw new Error(`${day}: no rows inside the box`);
    perDay.push(cells);
    box_hot.push(hot);
    box_observed.push(observed);
  }

  const ids = [...everObserved].sort();
  const hexes = ids.map((id) => {
    const c = centre.get(id);
    if (!c) throw new Error(`No centre recorded for ${id}`);
    return { id, lat: roundCoord(c.lat), lon: roundCoord(c.lon) };
  });
  const good = perDay.map((cells) => ids.map((id) => cells.get(id)?.[0] ?? 0));
  const bad = perDay.map((cells) => ids.map((id) => cells.get(id)?.[1] ?? 0));

  // The kept hexes must reproduce the whole-box counts exactly.
  days.forEach((day, d) => {
    let hot = 0;
    let observed = 0;
    for (let i = 0; i < ids.length; i++) {
      if (isObserved(good[d][i], bad[d][i])) observed++;
      if (isHot(good[d][i], bad[d][i])) hot++;
    }
    if (hot !== box_hot[d] || observed !== box_observed[d]) {
      throw new Error(`${day}: kept hexes give ${hot}/${observed}, whole box gives ${box_hot[d]}/${box_observed[d]}`);
    }
  });

  const display_start = days.indexOf(APP.DISPLAY_START);
  if (display_start < 0) throw new Error(`DISPLAY_START ${APP.DISPLAY_START} is not among the days`);

  const noHeader = days.filter((day) => meta[day].last_modified === null);
  const copied = days.filter((day) => meta[day].origin === "sample-copy");
  const knowable_from = days.map((day) => meta[day].last_modified ?? fallbackKnowable(day));

  const out: AircraftData = {
    generated_at: new Date().toISOString(),
    source: AIRCRAFT_SOURCE,
    box: { ...RULE.BOX },
    days,
    display_start,
    knowable_from,
    hexes,
    good,
    bad,
    box_hot,
    box_observed,
  };
  fs.writeFileSync(`${OUT_FILE}.part`, JSON.stringify(out));
  fs.renameSync(`${OUT_FILE}.part`, OUT_FILE);

  const bytes = fs.statSync(OUT_FILE).size;
  console.log(`Wrote ${OUT_FILE}: ${bytes} bytes, ${days.length} days, ${hexes.length} hexes, display_start ${display_start}`);
  if (bytes > SIZE_REPORT_BYTES) console.warn(`  File is over ${SIZE_REPORT_BYTES} bytes`);
  console.log(`Days with no Last-Modified header (next day ${FALLBACK_KNOWABLE_HOUR_UTC}:00 UTC used): ${noHeader.length} of ${days.length}`);
  if (noHeader.length > 0 && noHeader.length < days.length) console.log(`  ${noHeader.join(" ")}`);
  console.log(`Days copied from local samples: ${copied.length ? copied.join(" ") : "none"}`);
  const flagged = days.filter((day) => suspect.has(day));
  console.log(`Days the manifest marks as suspect: ${flagged.length ? flagged.join(" ") : "none"}`);
  console.log("day         box_hot box_observed knowable_from");
  days.forEach((day, d) => console.log(`${day} ${String(box_hot[d]).padStart(7)} ${String(box_observed[d]).padStart(12)} ${knowable_from[d]}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
