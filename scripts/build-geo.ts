// Builds public/geo/land.json: the base map drawn by deck.gl, with no tiles and no network at run time.
// Source: Natural Earth admin-0 countries (public domain).
// Run from the project folder: npx tsx scripts/build-geo.ts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bboxClip from "@turf/bbox-clip";
import simplify from "@turf/simplify";
import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";
import { LAND_BOX } from "../lib/geoMath";

// ---------- settings ----------
// The extent, [west, south, east, north], is LAND_BOX in lib/geoMath.ts, shared with the map.

const BASE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/";
/** Tried in order. The first one that downloads and fits the size target is used. */
const SOURCE_FILES = ["ne_10m_admin_0_countries.geojson", "ne_50m_admin_0_countries.geojson"];

const OUT_FILE = path.join(process.cwd(), "public", "geo", "land.json");
/** Raw downloads are kept outside the project so a second run is quick. */
const CACHE_DIR = path.join(os.tmpdir(), "aurorashield-geo-raw");

const DECIMALS = 3;
const TARGET_BYTES = 2_000_000;
/**
 * Simplification tolerances in degrees, tried in order until the file fits. 0 means none.
 * 0.003 degrees is about 330 m north-south: under 2 px at the closest zoom the map allows.
 */
const TOLERANCES = [0, 0.003, 0.005, 0.008, 0.012, 0.02];
/** A ring needs four positions (three corners and the closing point). */
const MIN_RING_POSITIONS = 4;
const DOWNLOAD_TIMEOUT_MS = 180_000;

// ---------- helpers ----------

type LandGeometry = Polygon | MultiPolygon;
type LandFeature = Feature<LandGeometry, { name: string }>;

async function download(file: string): Promise<string> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cached = path.join(CACHE_DIR, file);
  if (fs.existsSync(cached) && fs.statSync(cached).size > 0) {
    console.log(`using cached ${cached}`);
    return fs.readFileSync(cached, "utf8");
  }
  const url = BASE_URL + file;
  console.log(`downloading ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} for ${url}`);
  const text = await res.text();
  fs.writeFileSync(cached, text);
  console.log(`downloaded ${(text.length / 1e6).toFixed(1)} MB`);
  return text;
}

function polygonsOf(g: LandGeometry): Position[][][] {
  return g.type === "Polygon" ? [g.coordinates] : g.coordinates;
}

function intersectsBox(g: LandGeometry, box: [number, number, number, number]): boolean {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const poly of polygonsOf(g)) {
    for (const p of poly[0]) {
      if (p[0] < w) w = p[0];
      if (p[0] > e) e = p[0];
      if (p[1] < s) s = p[1];
      if (p[1] > n) n = p[1];
    }
  }
  return w <= box[2] && e >= box[0] && s <= box[3] && n >= box[1];
}

function round(v: number): number {
  const f = 10 ** DECIMALS;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r; // no "-0" in the file
}

/** Rounds a ring, drops repeated positions, closes it. Returns null if it collapses. */
function cleanRing(ring: Position[]): Position[] | null {
  const out: Position[] = [];
  for (const p of ring) {
    const x = round(p[0]);
    const y = round(p[1]);
    const last = out[out.length - 1];
    if (last && last[0] === x && last[1] === y) continue;
    out.push([x, y]);
  }
  if (out.length === 0) return null;
  const first = out[0];
  const last = out[out.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
  return out.length >= MIN_RING_POSITIONS ? out : null;
}

function ringArea(ring: Position[]): number {
  let a = 0;
  for (let i = 1; i < ring.length; i++) a += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  return Math.abs(a) / 2;
}

/** Rounds and cleans a geometry. Returns null if nothing is left. */
function cleanGeometry(g: LandGeometry): MultiPolygon | Polygon | null {
  const polys: Position[][][] = [];
  for (const poly of polygonsOf(g)) {
    if (poly.length === 0) continue;
    const outer = cleanRing(poly[0]);
    if (!outer || ringArea(outer) === 0) continue;
    const rings: Position[][] = [outer];
    for (let i = 1; i < poly.length; i++) {
      const hole = cleanRing(poly[i]);
      if (hole && ringArea(hole) > 0) rings.push(hole);
    }
    polys.push(rings);
  }
  if (polys.length === 0) return null;
  return polys.length === 1
    ? { type: "Polygon", coordinates: polys[0] }
    : { type: "MultiPolygon", coordinates: polys };
}

function countPositions(features: LandFeature[]): number {
  let n = 0;
  for (const f of features) for (const poly of polygonsOf(f.geometry)) for (const ring of poly) n += ring.length;
  return n;
}

function nameOf(props: Record<string, unknown> | null): string {
  const v = props?.NAME ?? props?.name ?? props?.ADMIN ?? props?.admin;
  if (typeof v !== "string" || v.length === 0) throw new Error("feature without a name property");
  return v;
}

/** Filter to the box, clip, optionally simplify, round. */
function build(raw: FeatureCollection, tolerance: number): LandFeature[] {
  const out: LandFeature[] = [];
  for (const f of raw.features) {
    const g = f.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    if (!intersectsBox(g, LAND_BOX)) continue;
    const clipped = bboxClip(f as Feature<LandGeometry>, LAND_BOX).geometry as LandGeometry;
    let geom: LandGeometry | null = cleanGeometry(clipped);
    if (!geom) continue;
    if (tolerance > 0) {
      // Clean first so the simplifier never sees an empty or degenerate ring.
      geom = simplify(geom, { tolerance, highQuality: true, mutate: true });
      geom = cleanGeometry(geom);
      if (!geom) continue;
    }
    out.push({ type: "Feature", properties: { name: nameOf(f.properties) }, geometry: geom });
  }
  return out;
}

// ---------- main ----------

async function main(): Promise<void> {
  let written = false;
  for (const file of SOURCE_FILES) {
    let raw: FeatureCollection;
    try {
      raw = JSON.parse(await download(file)) as FeatureCollection;
    } catch (err) {
      console.log(`could not use ${file}: ${(err as Error).message}`);
      continue;
    }
    if (raw.type !== "FeatureCollection" || !Array.isArray(raw.features) || raw.features.length === 0) {
      console.log(`could not use ${file}: not a feature collection`);
      continue;
    }
    for (const tolerance of TOLERANCES) {
      const features = build(raw, tolerance);
      if (features.length === 0) throw new Error(`no land inside the box from ${file}`);
      const collection = { type: "FeatureCollection", bbox: LAND_BOX, source: `Natural Earth, ${file}`, features };
      const json = JSON.stringify(collection);
      const bytes = Buffer.byteLength(json);
      console.log(
        `${file} tolerance ${tolerance}: ${features.length} features, ` +
          `${countPositions(features)} positions, ${(bytes / 1e6).toFixed(2)} MB`,
      );
      if (bytes <= TARGET_BYTES) {
        fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
        fs.writeFileSync(OUT_FILE, json);
        console.log(`wrote ${OUT_FILE} (${bytes} bytes)`);
        written = true;
        break;
      }
    }
    if (written) break;
    console.log(`${file} does not fit ${TARGET_BYTES} bytes at any tolerance; trying the next source`);
  }
  if (!written) throw new Error("land.json was not written: no source could be downloaded and fitted");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
