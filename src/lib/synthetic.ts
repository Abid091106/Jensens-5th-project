// SYNTHETIC DEMO DATA. Clearly fake, for UI work and Wi-Fi failure only.
// Never present this as real. The UI shows a red "SYNTHETIC" banner.

import { FLIGHT_SITES, REGIONS } from "./regions";
import { alfvenSpeedKms, newellCoupling, sigmaPhiRisk } from "./mhd";
import { verdictFor } from "./rules";
import type { AuroraPoint, IntegrityState, Severity } from "./types";

const FAKE_SEVERITY: Record<string, Severity> = {
  "gulf-of-finland": "SEVERE",
  aland: "MODERATE",
  "stockholm-gotland": "SEVERE",
  "eastern-baltic": "MODERATE",
  lapland: "NONE",
};

export function syntheticState(asOf: string | null): IntegrityState {
  const sw = { v: 520, n: 6, by: 3, bz: -8, bt: 9, kp: 5 };
  const aurora: AuroraPoint[] = [];
  for (let lat = 54; lat <= 72; lat += 1)
    for (let lon = 4; lon <= 34; lon += 1) {
      const value = Math.max(0, 40 - Math.abs(lat - 67.5) * 9 + 4 * Math.sin(lon / 3));
      if (value > 0) aurora.push({ lon, lat, value: Math.round(value) });
    }
  const regions = REGIONS.map((r) => {
    let aurora_max = 0;
    for (const p of aurora)
      if (p.lat >= r.box.minLat && p.lat <= r.box.maxLat && p.lon >= r.box.minLon && p.lon <= r.box.maxLon) aurora_max = Math.max(aurora_max, p.value);
    const space_weather_risk = sigmaPhiRisk(aurora_max, sw.kp);
    const sev = FAKE_SEVERITY[r.id];
    return {
      id: r.id,
      region: r.name,
      center: r.center,
      reported_interference: sev,
      space_weather_risk,
      aurora_max,
      verdict: verdictFor(sev, space_weather_risk),
      data_coverage: r.coverage,
      sources:
        sev === "NONE"
          ? []
          : Array.from({ length: sev === "SEVERE" ? 3 : 2 }, (_, k) => ({
              type: (k === 0 ? "NOTAM" : "news") as "NOTAM" | "news",
              title: `SYNTHETIC example report ${k + 1}: ${r.name}`,
              url: `https://example.com/synthetic/${r.id}/${k}`,
              snippet: "Synthetic placeholder. Not a real report.",
              published_at: new Date(Date.now() - (6 + k * 17 + r.name.length) * 3600_000).toISOString(),
              retrieved_at: new Date().toISOString(),
            })),
    };
  });
  const byId = Object.fromEntries(regions.map((r) => [r.id, r]));
  return {
    generated_at: new Date().toISOString(),
    data_mode: "SYNTHETIC_DEMO",
    evidence_source: "SYNTHETIC (not real data)",
    space_weather: {
      source: "SYNTHETIC (not NOAA)",
      model: "MHD space-weather model (analytical MHD relations)",
      observed_at: null,
      solar_wind_kms: sw.v,
      density_cm3: sw.n,
      by_nt: sw.by,
      bz_nt: sw.bz,
      bt_nt: sw.bt,
      alfven_speed_kms: alfvenSpeedKms(sw.bt, sw.n),
      newell_coupling: newellCoupling(sw.v, sw.by, sw.bz),
      kp: sw.kp,
      risk_proxy_label: "σφ risk proxy (estimated from aurora strength), not a measurement",
      history: {
        speed: Array.from({ length: 40 }, (_, i) => Math.round(480 + 40 * Math.sin(i / 5) + i)),
        bz: Array.from({ length: 40 }, (_, i) => +(-3 - 5 * Math.sin(i / 7) + (i > 30 ? -3 : 0)).toFixed(1)),
        kp: Array.from({ length: 40 }, (_, i) => +(3.3 + i / 20 + 0.4 * Math.sin(i / 4)).toFixed(2)),
      },
      ok: true,
    },
    aurora_grid: aurora,
    regions,
    flight_sites: FLIGHT_SITES.map((s) => ({ ...s, verdict: byId[s.region_id].verdict, placeholder: true as const })),
    replay: { mode: asOf ? "TIME_MACHINE" : "LIVE", as_of: asOf },
    warnings: ["SYNTHETIC DEMO DATA: not real. Use only for UI work or if venue Wi-Fi fails."],
  };
}
