// The decision rule. Deterministic: four inputs in, one verdict out.
// News and posts are evidence only and never reach this function.

import { RULE, RULE_ID } from "@/config/rule";
import type { AircraftEvidence, NoticeEvidence, Receiver, SunEvidence, Verdict } from "./types";

export type AircraftPattern = "NEW" | "PERSISTENT" | "NONE";

export interface RuleResult {
  verdict: Verdict;
  trust_gps: boolean;
  coverage: "OK" | "LOW";
  /** NEW: above the area's own normal. PERSISTENT: at its usual level, and that level is high. */
  pattern: AircraftPattern;
  summary: string;
  rule: { id: string; thresholds: Record<string, number> };
}

function fmtUtc(iso: string): string {
  const d = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

export function aircraftPattern(aircraft: AircraftEvidence): AircraftPattern {
  if (aircraft.level === "ALARM") return "NEW";
  if (
    aircraft.level === "NORMAL" &&
    aircraft.cells_with_data > 0 &&
    aircraft.hot_cells >= RULE.MIN_HOT_CELLS &&
    aircraft.hot_cells / aircraft.cells_with_data >= RULE.PERSISTENT_HOT_FRACTION
  ) {
    return "PERSISTENT";
  }
  return "NONE";
}

export function decide(
  aircraft: AircraftEvidence,
  notices: NoticeEvidence,
  sun: SunEvidence,
  receiver: Receiver = RULE.DEFAULT_RECEIVER,
): RuleResult {
  const pattern = aircraftPattern(aircraft);
  const noticeNew = notices.level === "NEW";
  const interference = pattern !== "NONE" || noticeNew;
  const sunActive = sun.level === "ACTIVE";
  const coverage: "OK" | "LOW" = aircraft.level === "LOW_COVERAGE" ? "LOW" : "OK";

  let verdict: Verdict;
  if (interference && !sunActive) verdict = "INTERFERENCE_NOT_NATURAL";
  else if (interference && sunActive) verdict = "INTERFERENCE_CAUSE_UNCERTAIN";
  // Solar activity alone is a problem only for centimetre positioning.
  else if (sunActive && sun.in_aurora_zone && receiver === "precise") verdict = "NATURAL_RISK";
  else verdict = "NO_KNOWN_ISSUE";

  const parts: string[] = [];
  const kp = sun.kp.toFixed(1);
  const usual = pattern === "PERSISTENT" && !noticeNew;
  // Set only when the sun counts as active because of the Geospace forecast and not the measured Kp
  // (RULE.KP_FORECAST_COUNTS). The sentence then names the forecast instead of calling the sun active.
  const predicted =
    sunActive && sun.kp < RULE.KP_ACTIVE && sun.forecast !== undefined && sun.forecast.kp_max >= RULE.KP_ACTIVE
      ? `The Geospace model predicts Kp ${sun.forecast.kp_max.toFixed(1)} within the hour (measured Kp ${kp})`
      : null;

  if (verdict === "INTERFERENCE_NOT_NATURAL") {
    parts.push(
      usual
        ? `GPS is unreliable here, and that is the usual state of this area. The sun is calm (Kp ${kp}), so a natural cause is ruled out.`
        : `GPS is unreliable here. The sun is calm (Kp ${kp}), so a natural cause is ruled out.`,
    );
  } else if (verdict === "INTERFERENCE_CAUSE_UNCERTAIN") {
    parts.push(
      predicted
        ? `GPS is unreliable here. ${predicted}, so the cause is unclear.`
        : `GPS is unreliable here. The sun is also active (Kp ${kp}), so the cause is unclear.`,
    );
  } else if (verdict === "NATURAL_RISK") {
    parts.push(
      predicted
        ? `No interference is reported here. ${predicted} and this point is in the aurora zone, so centimetre positioning may degrade.`
        : `No interference is reported here. The sun is active (Kp ${kp}) and this point is in the aurora zone, so centimetre positioning may degrade.`,
    );
  } else {
    parts.push("No GPS problem is known here.");
    if (sunActive && sun.in_aurora_zone) {
      // Reached only for a standard receiver: a precise one gets NATURAL_RISK above.
      parts.push(
        predicted
          ? `${predicted} and this point is in the aurora zone. Ordinary GPS should stay usable. Centimetre positioning may degrade.`
          : `The sun is active (Kp ${kp}) and this point is in the aurora zone. Ordinary GPS should stay usable. Centimetre positioning may degrade.`,
      );
    } else if (sunActive) {
      parts.push(
        predicted
          ? `${predicted}, but this point is south of the aurora zone.`
          : `The sun is active (Kp ${kp}), but this point is south of the aurora zone.`,
      );
    }
  }

  if (pattern === "NEW") {
    parts.push(
      `Aircraft reported poor position accuracy in ${aircraft.hot_cells} map cells within ${aircraft.radius_km} km. Normal for this area is ${aircraft.normal_mean}.`,
    );
  } else if (pattern === "PERSISTENT") {
    parts.push(
      `Aircraft reported poor position accuracy in ${aircraft.hot_cells} of ${aircraft.cells_with_data} map cells within ${aircraft.radius_km} km. The usual number here is ${aircraft.normal_mean}.`,
    );
  }
  if (noticeNew) {
    const newest = [...notices.rows].sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0];
    if (newest) parts.push(`Official notice ${newest.id} took effect on ${fmtUtc(newest.valid_from)}.`);
  } else if (notices.level === "STANDING") {
    const ids = notices.rows.map((r) => r.id).join(", ");
    parts.push(
      pattern === "NONE"
        ? `A long-running official warning covers this area (${ids}). On its own it does not change the answer.`
        : `A long-running official warning covers this area (${ids}).`,
    );
  }
  if (coverage === "LOW") {
    parts.push("Few aircraft fly here, so the aircraft evidence is thin.");
  }

  return {
    verdict,
    trust_gps: verdict === "NO_KNOWN_ISSUE",
    coverage,
    pattern,
    summary: parts.join(" "),
    rule: {
      id: RULE_ID,
      thresholds: {
        min_aircraft: RULE.MIN_AIRCRAFT,
        hot_share: RULE.HOT_SHARE,
        area_radius_km: RULE.AREA_RADIUS_KM,
        baseline_days: RULE.BASELINE_DAYS,
        alarm_sd: RULE.ALARM_SD,
        min_hot_cells: RULE.MIN_HOT_CELLS,
        persistent_hot_fraction: RULE.PERSISTENT_HOT_FRACTION,
        min_cells_for_coverage: RULE.MIN_CELLS_FOR_COVERAGE,
        notice_new_days: RULE.NOTICE_NEW_DAYS,
        kp_active: RULE.KP_ACTIVE,
        kp_lookback_hours: RULE.KP_LOOKBACK_HOURS,
        ...(RULE.AURORA_ZONE_MODEL === "kp_oval"
          ? { aurora_edge_at_kp0: RULE.AURORA_EDGE_AT_KP0, aurora_edge_per_kp: RULE.AURORA_EDGE_PER_KP }
          : { aurora_zone_min_lat: RULE.AURORA_ZONE_MIN_LAT }),
      },
    },
  };
}
