// Downloads the satellite images drawn under the map, so the map needs no network at run time.
// Source: NASA Blue Marble Next Generation (public domain), served by NASA GIBS as a WMS.
// The images are requested in Web Mercator (EPSG:3857), the projection the map draws in.
// Run from the project folder: npx tsx scripts/build-imagery.ts

import fs from "node:fs";
import path from "node:path";
import { IMAGERY } from "../lib/geoMath";
import type { Box } from "../lib/geoMath";

// ---------- settings ----------

const WMS_URL = "https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi";
const WMS_LAYER = "BlueMarble_NextGeneration";
const OUT_DIR = path.join(process.cwd(), "public", "geo");
/** Radius of the Web Mercator sphere, metres. */
const MERCATOR_RADIUS_M = 6378137;
const DOWNLOAD_TIMEOUT_MS = 240_000;
/** A real image of this size is far larger; anything smaller is an error page. */
const MIN_BYTES = 50_000;
/** JPEG files start with these two bytes. */
const JPEG_MAGIC = [0xff, 0xd8];

// ---------- helpers ----------

const mercatorX = (lon: number): number => (MERCATOR_RADIUS_M * lon * Math.PI) / 180;
const mercatorY = (lat: number): number =>
  MERCATOR_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

async function fetchImage(file: string, box: Box, maxPixels: number): Promise<void> {
  const [west, south, east, north] = box;
  const x0 = mercatorX(west);
  const x1 = mercatorX(east);
  const y0 = mercatorY(south);
  const y1 = mercatorY(north);
  const aspect = (y1 - y0) / (x1 - x0);
  const width = aspect > 1 ? Math.round(maxPixels / aspect) : maxPixels;
  const height = aspect > 1 ? maxPixels : Math.round(maxPixels * aspect);
  const query = new URLSearchParams({
    SERVICE: "WMS",
    REQUEST: "GetMap",
    VERSION: "1.3.0",
    LAYERS: WMS_LAYER,
    STYLES: "",
    FORMAT: "image/jpeg",
    CRS: "EPSG:3857",
    BBOX: [x0, y0, x1, y1].map((v) => v.toFixed(1)).join(","),
    WIDTH: String(width),
    HEIGHT: String(height),
  });
  const url = `${WMS_URL}?${query.toString()}`;
  console.log(`downloading ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} for ${file}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < MIN_BYTES || bytes[0] !== JPEG_MAGIC[0] || bytes[1] !== JPEG_MAGIC[1]) {
    throw new Error(`${file}: the server did not return a JPEG image (${bytes.length} bytes)`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = path.join(OUT_DIR, file);
  fs.writeFileSync(out, bytes);
  console.log(`wrote ${out}: ${width} x ${height} px, ${bytes.length} bytes`);
}

// ---------- main ----------

async function main(): Promise<void> {
  await fetchImage(IMAGERY.far.file, IMAGERY.far.box, IMAGERY.far.maxPixels);
  await fetchImage(IMAGERY.near.file, IMAGERY.near.box, IMAGERY.near.maxPixels);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
