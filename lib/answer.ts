// Gathers the four inputs and applies the rule. Server only. No billing here.

import { areaStats } from "@/lib/aircraft";
import { sunAt } from "@/lib/sun";
import { noticesAt } from "@/lib/notices";
import { sourcesFor } from "@/lib/keenable";
import { decide, type RuleResult } from "@/lib/rule";
import type { AircraftEvidence, NoticeEvidence, Receiver, Source, SunEvidence } from "@/lib/types";

export interface Computed {
  aircraft: AircraftEvidence;
  notices: NoticeEvidence;
  sun: SunEvidence;
  sources: Source[];
  result: RuleResult;
  timing_ms: Record<string, number>;
}

type DemoGlobals = typeof globalThis & { __auroraFailNext?: boolean };

/** Demo switch: arm one deliberate failure. Shown and labelled as a demo switch in the UI. */
export function armFailNext(): void {
  (globalThis as DemoGlobals).__auroraFailNext = true;
}

function takeFailNext(): boolean {
  const g = globalThis as DemoGlobals;
  if (g.__auroraFailNext) {
    g.__auroraFailNext = false;
    return true;
  }
  return false;
}

async function timed<T>(label: string, into: Record<string, number>, p: Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await p;
  } finally {
    into[label] = Math.round(performance.now() - t0);
  }
}

/**
 * live = true: the answer is about now and reads live sources.
 * live = false: the answer is about the past moment `at` and uses only what was knowable then.
 */
export async function computeAnswer(
  lat: number,
  lon: number,
  at: Date,
  live: boolean,
  receiver: Receiver,
): Promise<Computed> {
  const timing: Record<string, number> = {};
  if (takeFailNext()) {
    throw new Error("Demo switch: a data source was switched off for this one answer.");
  }
  const t0 = performance.now();
  const aircraft = areaStats(lat, lon, at);
  timing.aircraft = Math.round(performance.now() - t0);

  const [notices, sun, sources] = await Promise.all([
    timed("notices", timing, noticesAt(lat, lon, at, live)),
    timed("sun", timing, sunAt(at, lat, lon, live)),
    // Sources are evidence only. A failed search must not fail the paid answer.
    timed(
      "sources",
      timing,
      sourcesFor(lat, lon, at, live).catch(() => [] as Source[]),
    ),
  ]);

  const result = decide(aircraft, notices, sun, receiver);
  return { aircraft: { ...aircraft, pattern: result.pattern }, notices, sun, sources, result, timing_ms: timing };
}
