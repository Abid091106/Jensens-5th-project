// Downloads the GFZ Potsdam Kp values and writes public/data/sun.json (type SunData).
// Run from the project folder: npx tsx --env-file=.env.local scripts/fetch-sun.ts
// Owned by the Data workstream.

import fs from "node:fs";
import path from "node:path";
import { APP } from "../config/app";
import type { SunData } from "../lib/types";

const NOWCAST_URL = "https://kp.gfz-potsdam.de/app/files/Kp_ap_nowcast.txt";
/** GFZ's own web service. Used only for days before the first row of the nowcast file. */
const GFZ_JSON_URL = "https://kp.gfz.de/app/json/";
const RAW_DIR = path.join(process.cwd(), "data", "raw");
const OUT_FILE = path.join(process.cwd(), "public", "data", "sun.json");
const FETCH_TIMEOUT_MS = 60_000;
const KP_INTERVAL_MS = 3 * 3_600_000;
const SOURCE_NOWCAST = "GFZ Potsdam Kp nowcast";
const SOURCE_WITH_EARLIER = "GFZ Potsdam Kp index (nowcast file; earlier days from the GFZ Kp web service)";

interface Row {
  t: number;
  kp: number;
}

async function get(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** Rows are `YYYY MM DD hh.h hh._m days days_m Kp ap D`; Kp is -1.000 when missing. */
function parseNowcast(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const p = line.trim().split(/\s+/);
    if (p.length < 9) throw new Error(`Unexpected nowcast row: ${line}`);
    const [y, m, d] = [Number(p[0]), Number(p[1]), Number(p[2])];
    const hour = Number(p[3]);
    const kp = Number(p[7]);
    const t = Date.UTC(y, m - 1, d) + hour * 3_600_000;
    if (!Number.isFinite(t) || !Number.isFinite(kp)) throw new Error(`Unreadable nowcast row: ${line}`);
    if (kp < 0) continue;
    rows.push({ t, kp });
  }
  if (rows.length === 0) throw new Error("The nowcast file has no Kp rows");
  return rows;
}

async function fetchEarlier(startMs: number, endMs: number): Promise<Row[]> {
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  const url = `${GFZ_JSON_URL}?start=${iso(startMs)}&end=${iso(endMs)}&index=Kp`;
  const text = await get(url);
  fs.writeFileSync(path.join(RAW_DIR, "gfz_kp_earlier.json"), text);
  const j = JSON.parse(text) as { datetime?: string[]; Kp?: number[] };
  if (!Array.isArray(j.datetime) || !Array.isArray(j.Kp) || j.datetime.length !== j.Kp.length) {
    throw new Error("Unexpected reply from the GFZ Kp web service");
  }
  const rows: Row[] = [];
  j.datetime.forEach((dt, i) => {
    const t = Date.parse(dt);
    const kp = Number(j.Kp![i]);
    if (Number.isNaN(t) || !Number.isFinite(kp)) throw new Error(`Unreadable GFZ row: ${dt} ${j.Kp![i]}`);
    if (kp >= 0) rows.push({ t, kp });
  });
  return rows;
}

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

  const startMs = Date.parse(`${APP.DOWNLOAD_START}T00:00:00Z`);
  const nowMs = Date.now();

  const text = await get(NOWCAST_URL);
  fs.writeFileSync(path.join(RAW_DIR, "Kp_ap_nowcast.txt"), text);
  const nowcast = parseNowcast(text);
  const firstNowcast = nowcast[0].t;
  console.log(`Nowcast file: ${nowcast.length} Kp rows, ${new Date(firstNowcast).toISOString()} to ${new Date(nowcast[nowcast.length - 1].t).toISOString()}`);

  const byTime = new Map<number, number>();
  let source = SOURCE_NOWCAST;
  if (firstNowcast > startMs) {
    const earlier = await fetchEarlier(startMs, firstNowcast - 1000);
    for (const r of earlier) if (r.t < firstNowcast) byTime.set(r.t, r.kp);
    source = SOURCE_WITH_EARLIER;
    console.log(`Nowcast starts after ${APP.DOWNLOAD_START}: ${byTime.size} earlier rows read from the GFZ Kp web service`);
  }
  for (const r of nowcast) byTime.set(r.t, r.kp);

  const rows = [...byTime.entries()]
    .map(([t, kp]) => ({ t, kp }))
    .filter((r) => r.t >= startMs && r.t <= nowMs)
    .sort((a, b) => a.t - b.t);
  if (rows.length === 0) throw new Error("No Kp rows in the window");

  // Every 3-hour interval from DOWNLOAD_START to the last row must be present.
  const missing: string[] = [];
  const have = new Set(rows.map((r) => r.t));
  for (let t = startMs; t <= rows[rows.length - 1].t; t += KP_INTERVAL_MS) {
    if (!have.has(t)) missing.push(new Date(t).toISOString());
  }
  if (missing.length > 0) {
    throw new Error(`Kp is missing for ${missing.length} intervals: ${missing.slice(0, 10).join(", ")}`);
  }

  const dayMax = new Map<string, number>();
  for (const r of rows) {
    const day = new Date(r.t).toISOString().slice(0, 10);
    dayMax.set(day, Math.max(dayMax.get(day) ?? -Infinity, r.kp));
  }

  const out: SunData = {
    generated_at: new Date().toISOString(),
    source,
    kp3h: rows.map((r) => ({ t: new Date(r.t).toISOString(), kp: r.kp })),
    daily_max: [...dayMax.entries()].map(([day, kp]) => ({ day, kp })),
  };
  fs.writeFileSync(`${OUT_FILE}.part`, JSON.stringify(out));
  fs.renameSync(`${OUT_FILE}.part`, OUT_FILE);

  console.log(`Wrote ${OUT_FILE}: ${fs.statSync(OUT_FILE).size} bytes, ${out.kp3h.length} intervals, ${out.kp3h[0].t} to ${out.kp3h[out.kp3h.length - 1].t}`);
  console.log(`Source: ${source}`);
  console.log(out.daily_max.map((d) => `${d.day} ${d.kp.toFixed(3)}`).join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
