// Geometry helpers for the map. Pure functions, no deck.gl imports. Owned by the Map workstream.
// Positions are [lon, lat] in degrees, the order deck.gl expects.

export type LonLat = [number, number];
/** [west, south, east, north] in degrees. */
export type Box = [number, number, number, number];

/**
 * Extent of the base map. scripts/build-geo.ts clips the land to it and the graticule is drawn over it.
 * Wider than RULE.BOX (the aircraft data) so the camera has room to move.
 */
export const LAND_BOX: Box = [-8, 46, 52, 76];

/**
 * Satellite images under the map, written by scripts/build-imagery.ts. Both are Web Mercator pictures
 * of the box given here: a sharp one of the base map's extent, and a wide coarse one that fills the
 * view out to the horizon so the sharp one has no visible edge.
 */
export const IMAGERY = {
  near: { file: "earth-near.jpg", box: LAND_BOX, maxPixels: 4096 },
  far: { file: "earth-far.jpg", box: [-60, 25, 110, 84] as Box, maxPixels: 2048 },
} as const;

/** Mean Earth radius. */
export const EARTH_RADIUS_KM = 6371.0088;

const RAD = Math.PI / 180;
/** Tolerance, in degrees, for deciding that a land vertex lies on the clip rectangle. */
const BOX_EDGE_EPSILON = 1e-9;
/** A drawable line needs two positions. */
const MIN_PATH_POSITIONS = 2;

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function roundTo(v: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/** "#rrggbb" to [r, g, b]. Throws on anything else so a wrong theme entry is seen at once. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** Great-circle distance in kilometres. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** The point reached from (lat, lon) after `distanceKm` on the initial bearing (degrees clockwise from north). */
export function destination(lat: number, lon: number, bearingDeg: number, distanceKm: number): LonLat {
  const d = distanceKm / EARTH_RADIUS_KM;
  const b = bearingDeg * RAD;
  const p1 = lat * RAD;
  const sinP2 = clamp(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b), -1, 1);
  const p2 = Math.asin(sinP2);
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinP2);
  return [l2 / RAD, p2 / RAD];
}

/** A geodesic circle as a closed ring (first position repeated at the end). */
export function geodesicCircle(lat: number, lon: number, radiusKm: number, steps: number): LonLat[] {
  const ring: LonLat[] = [];
  for (let i = 0; i < steps; i++) ring.push(destination(lat, lon, (360 * i) / steps, radiusKm));
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

/** 32-bit hash of a string (FNV-1a with a final mix). Deterministic across runs and machines. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * A position within `maxKm` of (lat, lon), chosen by the hash of `key`.
 * The same key always gives the same position, so pins do not move between runs.
 */
export function jitterAround(lat: number, lon: number, key: string, maxKm: number): LonLat {
  const h = hashString(key);
  const bearing = ((h & 0xffff) / 0x10000) * 360;
  // Square root spreads the points evenly over the disc instead of crowding the centre.
  const distance = Math.sqrt((h >>> 16) / 0xffff) * maxKm;
  return destination(lat, lon, bearing, distance);
}

/** Meridians and parallels every `stepDeg` degrees inside the box. Straight in Web Mercator, so two positions each. */
export function graticulePaths(box: Box, stepDeg: number): LonLat[][] {
  const [west, south, east, north] = box;
  const out: LonLat[][] = [];
  for (let lon = Math.ceil(west / stepDeg) * stepDeg; lon <= east; lon += stepDeg) {
    out.push([
      [lon, south],
      [lon, north],
    ]);
  }
  for (let lat = Math.ceil(south / stepDeg) * stepDeg; lat <= north; lat += stepDeg) {
    out.push([
      [west, lat],
      [east, lat],
    ]);
  }
  return out;
}

/**
 * Coast and border lines from clipped land polygons.
 * Segments that run along the clip rectangle are left out: they are where the file was cut, and are not coast.
 * `polygons` is a list of polygons, each a list of rings, each a list of positions.
 */
export function outlinePaths(polygons: number[][][][], box: Box): LonLat[][] {
  const [west, south, east, north] = box;
  const onVerticalEdge = (x: number) =>
    Math.abs(x - west) < BOX_EDGE_EPSILON || Math.abs(x - east) < BOX_EDGE_EPSILON;
  const onHorizontalEdge = (y: number) =>
    Math.abs(y - south) < BOX_EDGE_EPSILON || Math.abs(y - north) < BOX_EDGE_EPSILON;

  const out: LonLat[][] = [];
  for (const polygon of polygons) {
    for (const ring of polygon) {
      let path: LonLat[] = [];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        if (i > 0) {
          const q = ring[i - 1];
          const cut =
            (p[0] === q[0] && onVerticalEdge(p[0])) || (p[1] === q[1] && onHorizontalEdge(p[1]));
          if (cut) {
            if (path.length >= MIN_PATH_POSITIONS) out.push(path);
            path = [];
          }
        }
        path.push([p[0], p[1]]);
      }
      if (path.length >= MIN_PATH_POSITIONS) out.push(path);
    }
  }
  return out;
}

/** Radius of the Web Mercator sphere, metres. */
export const MERCATOR_RADIUS_M = 6378137;

/** Longitude and latitude in degrees to Web Mercator (EPSG:3857) metres. */
export function mercatorX(lon: number): number {
  return (MERCATOR_RADIUS_M * lon * Math.PI) / 180;
}
export function mercatorY(lat: number): number {
  return MERCATOR_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
}
