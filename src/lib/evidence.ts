// Layer A: observed interference, gathered by Keenable (blueprint §4).
// Keenable search returns web reports; we keep the GNSS-related ones, match
// them to regions by place name, and grade severity by keywords. Every
// report keeps its source URL so the UI can show it.

import { REGIONS } from "./regions";
import { fetchStructured, search, timeMachineSearch, type KeenableResult } from "./keenable";
import type { Severity, SourceRef } from "./types";

export const QUERIES = [
  "GNSS interference NOTAM Finland",
  "GPS jamming Gulf of Finland",
  "GPS interference Helsinki flights",
  "Fintraffic GPS disturbance",
  "Traficom satellite positioning interference",
  "GPS interference Stockholm Arlanda Gotland",
  "GPS jamming Baltic Sea ships aircraft",
  "GPS interference Lapland Rovaniemi",
];

const GNSS_RE = /\b(gps|gnss|jamming|jammed|spoofing|spoofed|satellite navigation|satellite positioning|paikannus|gps-häiriö)\b/i;
const SEVERE_RE = /\b(severe|exceptional|massive|major|serious|dozens of flights|widespread|unprecedented)\b/i;
const MODERATE_RE = /\b(jamming|jammed|spoofing|interference|disrupt\w*|disturbance|outage|lost (their )?gps|lost signal)\b/i;
const NOTAM_RE = /\bnotam\b|\b[A-Z]\d{4}\/\d{2}\b/i;
const AGENCY_RE = /(traficom\.fi|fintraffic\.fi|transportstyrelsen\.se|lfv\.se|\.gov\b|\.gov\.|\.mil\b|eurocontrol\.int|easa\.europa\.eu|icao\.int)/i;

const RANK: Record<Severity, number> = { NONE: 0, LOW: 1, MODERATE: 2, SEVERE: 3 };

export function gradeSeverity(text: string): Severity {
  if (SEVERE_RE.test(text)) return "SEVERE";
  if (MODERATE_RE.test(text)) return "MODERATE";
  return "LOW";
}

function sourceType(r: KeenableResult): SourceRef["type"] {
  const text = `${r.title} ${r.snippet}`;
  if (NOTAM_RE.test(text)) return "NOTAM";
  if (AGENCY_RE.test(r.url)) return "agency";
  return "news";
}

/** Which regions does a report mention? Specific places are checked before country names. */
export function matchRegions(text: string): string[] {
  const t = text.toLowerCase();
  return REGIONS.filter((r) => r.keywords.some((k) => t.includes(k))).map((r) => r.id);
}

export interface RegionEvidence {
  severity: Severity;
  sources: SourceRef[];
}

/** Recency window: live = last 7 days; replay = the 3 days before as_of. */
function inWindow(r: KeenableResult, asOf: Date | null): boolean {
  const ts = r.published_at ?? r.acquired_at;
  if (!ts) return asOf === null; // undated results only count in live mode
  const t = new Date(ts).getTime();
  if (Number.isNaN(t)) return false;
  const end = asOf ? asOf.getTime() : Date.now();
  const start = end - (asOf ? 3 : 7) * 86400_000;
  return t >= start && t <= end + 3600_000;
}

export async function gatherEvidence(asOf: string | null): Promise<{
  byRegion: Record<string, RegionEvidence>;
  warnings: string[];
  ok: boolean;
}> {
  const warnings: string[] = [];
  const asOfDate = asOf ? new Date(asOf) : null;
  const settled = await Promise.allSettled(
    QUERIES.map((q) => (asOf ? timeMachineSearch(q, asOf, 10) : search(q, 10))),
  );

  const failures = settled.filter((s) => s.status === "rejected") as PromiseRejectedResult[];
  if (failures.length) warnings.push(`Keenable: ${failures.length}/${QUERIES.length} queries failed (${String(failures[0].reason).slice(0, 160)})`);

  const seen = new Set<string>();
  const results: KeenableResult[] = [];
  for (const s of settled) {
    if (s.status !== "fulfilled") continue;
    for (const r of s.value) {
      if (!r?.url || seen.has(r.url)) continue;
      seen.add(r.url);
      results.push(r);
    }
  }

  const byRegion: Record<string, RegionEvidence> = {};
  for (const reg of REGIONS) byRegion[reg.id] = { severity: "NONE", sources: [] };

  const retrieved_at = new Date().toISOString();
  for (const r of results) {
    const text = `${r.title ?? ""} ${r.snippet ?? ""}`;
    if (!GNSS_RE.test(text) || !inWindow(r, asOfDate)) continue;
    const regionIds = matchRegions(text);
    if (!regionIds.length) continue;
    const sev = gradeSeverity(text);
    const ref: SourceRef = {
      type: sourceType(r),
      title: r.title ?? r.url,
      url: r.url,
      snippet: (r.snippet ?? "").slice(0, 280),
      published_at: r.published_at,
      retrieved_at,
    };
    for (const id of regionIds) {
      const ev = byRegion[id];
      ev.sources.push(ref);
      if (RANK[sev] > RANK[ev.severity]) ev.severity = sev;
    }
  }

  // Optional: let Keenable read the top pages and re-grade severity with a schema.
  if (process.env.ENABLE_KEENABLE_EXTRACTION === "1") {
    await refineWithFetch(byRegion).catch((e) => warnings.push(`Keenable extraction skipped: ${String(e).slice(0, 120)}`));
  }

  return { byRegion, warnings, ok: failures.length < QUERIES.length };
}

const EXTRACT_SCHEMA = {
  type: "object",
  properties: {
    is_gnss_interference_report: { type: "boolean" },
    severity: { type: "string", enum: ["LOW", "MODERATE", "SEVERE"] },
    places: { type: "array", items: { type: "string" } },
  },
  required: ["is_gnss_interference_report", "severity"],
};

async function refineWithFetch(byRegion: Record<string, RegionEvidence>) {
  const urls = Array.from(new Set(Object.values(byRegion).flatMap((e) => e.sources.map((s) => s.url)))).slice(0, 10);
  const pages = await fetchStructured(
    urls,
    "Is this page a report of GPS/GNSS interference (jamming or spoofing)? Grade its severity and list the places affected.",
    EXTRACT_SCHEMA,
  );
  const verdicts = new Map<string, any>();
  for (const p of pages) {
    try {
      verdicts.set(p.url, typeof p.content === "string" ? JSON.parse(p.content) : p.content);
    } catch {
      /* ignore unparsable pages */
    }
  }
  for (const ev of Object.values(byRegion)) {
    ev.sources = ev.sources.filter((s) => verdicts.get(s.url)?.is_gnss_interference_report !== false);
    let best: Severity = "NONE";
    for (const s of ev.sources) {
      const v = verdicts.get(s.url);
      const sev: Severity = v?.severity ?? gradeSeverity(`${s.title} ${s.snippet}`);
      if (RANK[sev] > RANK[best]) best = sev;
    }
    ev.severity = best;
  }
}
