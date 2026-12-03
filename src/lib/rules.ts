// The categorical rule (blueprint §4). No subtraction, no "% explained".
import type { Severity, SpaceRisk, Verdict } from "./types";

export function verdictFor(reported: Severity, risk: SpaceRisk): Verdict {
  const interference = reported === "MODERATE" || reported === "SEVERE";
  if (interference && risk === "LOW") return "SUSPECTED_EW_JAMMING";
  if (interference) return "MIXED";
  if (risk !== "LOW") return "NATURAL_RISK";
  return "NO_KNOWN_ISSUES";
}

export const VERDICT_TEXT: Record<Verdict, { label: string; advice: string; color: [number, number, number] }> = {
  SUSPECTED_EW_JAMMING: {
    label: "Suspected EW jamming",
    advice: "Not explained by space weather. Plan a reroute or manual operation.",
    color: [239, 68, 68],
  },
  MIXED: {
    label: "Mixed: cause uncertain",
    advice: "Space weather may contribute. Treat GNSS as unreliable.",
    color: [234, 179, 8],
  },
  NATURAL_RISK: {
    label: "Natural GNSS risk",
    advice: "Aurora activity. RTK may degrade. Consider waiting.",
    color: [249, 115, 22],
  },
  NO_KNOWN_ISSUES: {
    label: "No known issues",
    advice: "No reports and calm space weather (check data coverage).",
    color: [34, 197, 94],
  },
};
