// Builds and caches the integrity picture (blueprint §6).
// Live picture: refreshed at most every 2 minutes (blueprint change 5).
// Time Machine replays: cached per as_of forever (they never change).

import { FLIGHT_SITES, REGIONS } from "./regions";
import { fetchSpaceWeather } from "./noaa";
import { gatherEvidence } from "./evidence";
import { sigmaPhiRisk } from "./mhd";
import { verdictFor } from "./rules";
import { syntheticState } from "./synthetic";
import type { AuroraPoint, IntegrityState, RegionState } from "./types";

export const CACHE_TTL_MS = 2 * 60 * 1000;

type Cache = { live?: { at: number; state: IntegrityState; pending?: Promise<IntegrityState> }; replays: Map<string, IntegrityState> };
const g = globalThis as unknown as { __auroraCache?: Cache };
const cache: Cache = (g.__auroraCache ??= { replays: new Map() });

function maxAuroraIn(points: AuroraPoint[], box: (typeof REGIONS)[number]["box"]): number {
  let m = 0;
  for (const p of points) {
    if (p.lat >= box.minLat && p.lat <= box.maxLat && p.lon >= box.minLon && p.lon <= box.maxLon && p.value > m) m = p.value;
  }
  return m;
}

async function build(asOf: string | null): Promise<IntegrityState> {
  const warnings: string[] = [];
  // Space weather is always "now": NOAA's live feeds have no Time Machine.
  const [{ sw, aurora }, ev] = await Promise.all([fetchSpaceWeather(), gatherEvidence(asOf)]);
  // Never paint regions green from missing data: a failed source is an error, not "no issues".
  if (!ev.ok) throw new Error(`Live data unavailable: ${ev.warnings.join("; ")}`);
  if (aurora.length === 0) throw new Error(`Live data unavailable: ${sw.error ?? "NOAA OVATION aurora grid empty"}`);
  if (sw.error) warnings.push(sw.error);
  warnings.push(...ev.warnings);
  if (asOf) warnings.push("Replay: interference evidence is from Keenable Time Machine at as_of; space weather shown is current NOAA data.");

  const regions: RegionState[] = REGIONS.map((r) => {
    const aurora_max = maxAuroraIn(aurora, r.box);
    const space_weather_risk = sigmaPhiRisk(aurora_max, sw.kp);
    const e = ev.byRegion[r.id];
    return {
      id: r.id,
      region: r.name,
      center: r.center,
      reported_interference: e.severity,
      space_weather_risk,
      aurora_max,
      verdict: verdictFor(e.severity, space_weather_risk),
      data_coverage: r.coverage,
      sources: e.sources,
    };
  });

  const byId = Object.fromEntries(regions.map((r) => [r.id, r]));
  return {
    generated_at: new Date().toISOString(),
    data_mode: "LIVE",
    evidence_source: asOf ? "Keenable Time Machine" : "Keenable search",
    space_weather: sw,
    aurora_grid: aurora,
    regions,
    flight_sites: FLIGHT_SITES.map((s) => ({ ...s, verdict: byId[s.region_id].verdict, placeholder: true as const })),
    replay: { mode: asOf ? "TIME_MACHINE" : "LIVE", as_of: asOf },
    warnings,
  };
}

/** Current picture, served from cache if younger than 2 minutes. `force` runs a fresh sweep. */
export async function getLiveState(force = false): Promise<IntegrityState & { cache_age_s: number }> {
  const now = Date.now();
  const c = cache.live;
  if (!force && c && now - c.at < CACHE_TTL_MS) return { ...c.state, cache_age_s: Math.round((now - c.at) / 1000) };
  if (c?.pending) {
    const s = await c.pending;
    return { ...s, cache_age_s: 0 };
  }
  const pending = build(null);
  cache.live = { at: c?.at ?? 0, state: c?.state as IntegrityState, pending };
  try {
    const state = await pending;
    cache.live = { at: Date.now(), state };
    return { ...state, cache_age_s: 0 };
  } catch (e) {
    // Keep serving the last good picture if a sweep fails (blueprint §11 Q5).
    if (c?.state) {
      cache.live = { at: c.at, state: c.state };
      return { ...c.state, cache_age_s: Math.round((now - c.at) / 1000), warnings: [...c.state.warnings, `Sweep failed, serving last good cache: ${String(e)}`] };
    }
    cache.live = undefined;
    throw e;
  }
}

export async function getReplayState(asOf: string): Promise<IntegrityState & { cache_age_s: number }> {
  const hit = cache.replays.get(asOf);
  if (hit) return { ...hit, cache_age_s: 0 };
  const state = await build(asOf);
  if (!state.warnings.some((w) => w.startsWith("Keenable:"))) cache.replays.set(asOf, state);
  return { ...state, cache_age_s: 0 };
}

export function getSyntheticState(asOf: string | null): IntegrityState & { cache_age_s: number } {
  return { ...syntheticState(asOf), cache_age_s: 0 };
}

export type StateMode = "live" | "synthetic";
export async function getState(opts: { asOf?: string | null; mode?: StateMode; force?: boolean }) {
  if (opts.mode === "synthetic" || process.env.DEMO_MODE === "synthetic") return getSyntheticState(opts.asOf ?? null);
  if (opts.asOf) return getReplayState(opts.asOf);
  return getLiveState(opts.force);
}
