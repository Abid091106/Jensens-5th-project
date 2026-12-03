// Where a point sits relative to the aurora. Pure functions, no network.
//
// The aurora follows the Earth's magnetic field, not the map's latitude lines. So the test is done
// in geomagnetic latitude: latitude measured from the magnetic pole instead of the geographic pole.
//
// Sources:
//   Geomagnetic pole: IGRF-14 (International Geomagnetic Reference Field), centred-dipole pole for 2026.
//   Edge of the aurora: NOAA Space Weather Prediction Center, "Tips on Viewing the Aurora":
//   the equatorward edge sits near 66 - 2 x Kp degrees of geomagnetic latitude.

import { RULE } from "../config/rule";

const DEG = Math.PI / 180;

/** North geomagnetic pole of the centred dipole, IGRF-14, epoch 2026 (degrees). */
export const GEOMAGNETIC_POLE = { lat: 80.9, lon: -72.8 } as const;

/**
 * Geomagnetic latitude of a point (degrees), centred-dipole approximation.
 * sin(lat_m) = sin(lat) sin(lat_p) + cos(lat) cos(lat_p) cos(lon - lon_p)
 */
export function geomagneticLatitude(lat: number, lon: number): number {
  const s =
    Math.sin(lat * DEG) * Math.sin(GEOMAGNETIC_POLE.lat * DEG) +
    Math.cos(lat * DEG) * Math.cos(GEOMAGNETIC_POLE.lat * DEG) * Math.cos((lon - GEOMAGNETIC_POLE.lon) * DEG);
  return Math.asin(Math.max(-1, Math.min(1, s))) / DEG;
}

/** Geomagnetic latitude of the aurora's equatorward edge at a given Kp (degrees). The two numbers are in config/rule.ts. */
export function auroraEdgeLatitude(kp: number): number {
  return RULE.AURORA_EDGE_AT_KP0 - RULE.AURORA_EDGE_PER_KP * kp;
}

/** True when the point is at or poleward of the aurora's edge for this Kp. */
export function insideAuroraOval(lat: number, lon: number, kp: number): boolean {
  return geomagneticLatitude(lat, lon) >= auroraEdgeLatitude(kp);
}
