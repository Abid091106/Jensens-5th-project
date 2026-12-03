// NOAA SWPC public JSON feeds, fetched directly (blueprint change 4).
import { alfvenSpeedKms, newellCoupling } from "./mhd";
import type { AuroraPoint, SpaceWeather } from "./types";
import { THEATRE_BOX } from "./regions";

const BASE = "https://services.swpc.noaa.gov";
const URLS = {
  plasma: `${BASE}/products/solar-wind/plasma-5-minute.json`,
  mag: `${BASE}/products/solar-wind/mag-5-minute.json`,
  kp: `${BASE}/json/planetary_k_index_1m.json`,
  ovation: `${BASE}/json/ovation_aurora_latest.json`,
};

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

/** NOAA "products" feeds are arrays: [header, ...rows]. Return the newest row with all fields present. */
function latestRow(table: any[], fields: string[]): Record<string, string> | null {
  if (!Array.isArray(table) || table.length < 2) return null;
  const header: string[] = table[0];
  for (let i = table.length - 1; i >= 1; i--) {
    const row = table[i];
    const rec: Record<string, string> = {};
    header.forEach((h, j) => (rec[h] = row[j]));
    if (fields.every((f) => rec[f] !== null && rec[f] !== undefined && rec[f] !== "")) return rec;
  }
  return null;
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

export async function fetchSpaceWeather(): Promise<{ sw: SpaceWeather; aurora: AuroraPoint[] }> {
  const base: SpaceWeather = {
    source: "NOAA SWPC (solar wind, OVATION, Kp)",
    model: "MHD space-weather model (analytical MHD relations)",
    observed_at: null,
    solar_wind_kms: null,
    density_cm3: null,
    by_nt: null,
    bz_nt: null,
    bt_nt: null,
    alfven_speed_kms: null,
    newell_coupling: null,
    kp: null,
    risk_proxy_label: "σφ risk proxy (estimated from aurora strength), not a measurement",
    ok: false,
  };

  const [plasma, mag, kp, ovation] = await Promise.allSettled([
    getJson(URLS.plasma),
    getJson(URLS.mag),
    getJson(URLS.kp),
    getJson(URLS.ovation),
  ]);
  const errors: string[] = [];

  if (plasma.status === "fulfilled") {
    const r = latestRow(plasma.value, ["density", "speed"]);
    if (r) {
      base.density_cm3 = num(r.density);
      base.solar_wind_kms = num(r.speed);
      base.observed_at = r.time_tag ?? null;
    }
  } else errors.push("plasma");

  if (mag.status === "fulfilled") {
    const r = latestRow(mag.value, ["by_gsm", "bz_gsm", "bt"]);
    if (r) {
      base.by_nt = num(r.by_gsm);
      base.bz_nt = num(r.bz_gsm);
      base.bt_nt = num(r.bt);
    }
  } else errors.push("mag");

  if (kp.status === "fulfilled" && Array.isArray(kp.value) && kp.value.length) {
    const last = kp.value[kp.value.length - 1];
    base.kp = num(last.estimated_kp ?? last.kp_index);
  } else errors.push("kp");

  if (base.bt_nt !== null && base.density_cm3 !== null) base.alfven_speed_kms = alfvenSpeedKms(base.bt_nt, base.density_cm3);
  if (base.solar_wind_kms !== null && base.by_nt !== null && base.bz_nt !== null)
    base.newell_coupling = newellCoupling(base.solar_wind_kms, base.by_nt, base.bz_nt);

  let aurora: AuroraPoint[] = [];
  if (ovation.status === "fulfilled" && Array.isArray(ovation.value?.coordinates)) {
    aurora = (ovation.value.coordinates as [number, number, number][])
      .map(([lon, lat, value]) => ({ lon: lon > 180 ? lon - 360 : lon, lat, value }))
      .filter(
        (p) =>
          p.lat >= THEATRE_BOX.minLat && p.lat <= THEATRE_BOX.maxLat &&
          p.lon >= THEATRE_BOX.minLon && p.lon <= THEATRE_BOX.maxLon,
      );
  } else errors.push("ovation");

  base.ok = errors.length === 0;
  if (errors.length) base.error = `NOAA feeds unavailable: ${errors.join(", ")}`;
  return { sw: base, aurora };
}
