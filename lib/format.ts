// Display formatting for the panels. Owned by the Panels workstream.
// Every date is shown in UTC and built by hand, so the server render and the browser always agree.

import type { AircraftLevel, NoticeLevel, SunLevel, Verdict } from "./types";

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Shown where a date is absent or cannot be read. */
export const NOT_GIVEN = "not given";

/** Same width as a tabular digit; keeps a one-digit day from shifting the text after it. */
const FIGURE_SPACE = " ";

export type TimeInput = string | number | null | undefined;

export function toMs(v: TimeInput): number | null {
  if (v === null || v === undefined || v === "") return null;
  const ms = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function floorHour(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/** "22 Nov" */
export function fmtDay(v: TimeInput): string {
  const ms = toMs(v);
  if (ms === null) return NOT_GIVEN;
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "22 Nov 2026" */
export function fmtDayYear(v: TimeInput): string {
  const ms = toMs(v);
  if (ms === null) return NOT_GIVEN;
  return `${fmtDay(ms)} ${new Date(ms).getUTCFullYear()}`;
}

/** "12:34" */
export function fmtClock(v: TimeInput): string {
  const ms = toMs(v);
  if (ms === null) return NOT_GIVEN;
  const d = new Date(ms);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** "22 Nov, 12:34 UTC" */
export function fmtDateTime(v: TimeInput): string {
  const ms = toMs(v);
  if (ms === null) return NOT_GIVEN;
  return `${fmtDay(ms)}, ${fmtClock(ms)} UTC`;
}

/** "22 Nov 2026, 12:34 UTC". With `fixedWidth` a one-digit day is padded so the text does not shift. */
export function fmtDateTimeYear(v: TimeInput, fixedWidth = false): string {
  const ms = toMs(v);
  if (ms === null) return NOT_GIVEN;
  const d = new Date(ms);
  const day = `${d.getUTCDate()}`;
  return `${fixedWidth ? day.padStart(2, FIGURE_SPACE) : day} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${fmtClock(ms)} UTC`;
}

/** At most `maxDecimals` decimals, with trailing zeros removed: 3.3, 13, 0.5 */
export function fmtNum(n: number, maxDecimals = 1): string {
  if (!Number.isFinite(n)) return NOT_GIVEN;
  const s = n.toFixed(maxDecimals);
  return maxDecimals > 0 ? s.replace(/\.?0+$/, "") : s;
}

/** Whole number with thousands separators: 1,000 */
export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return NOT_GIVEN;
  const sign = n < 0 ? "-" : "";
  return sign + Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** "59.90°N 17.60°E" */
export function fmtCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}°${ns} ${Math.abs(lon).toFixed(2)}°${ew}`;
}

/** "412 ms" below one second, "1.24 s" above */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms)) return NOT_GIVEN;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** Long ids keep their start and end: "cct_3fKx81…9a2b" */
export function shortId(id: string, head = 10, tail = 4): string {
  return id.length <= head + tail + 1 ? id : `${id.slice(0, head)}…${id.slice(-tail)}`;
}

/** Only http and https links are rendered as links. Anything else is shown as text. */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : null;
}

// ---------- verdicts and levels in plain words ----------

export const VERDICT_TEXT: Record<Verdict, string> = {
  INTERFERENCE_NOT_NATURAL: "GPS is unreliable here",
  INTERFERENCE_CAUSE_UNCERTAIN: "GPS is unreliable here. Cause unclear.",
  NATURAL_RISK: "GPS may degrade here from solar activity",
  NO_KNOWN_ISSUE: "No known GPS problem here",
};

/** CSS colour for each verdict; the variables mirror config/theme.ts. */
export const VERDICT_COLOR: Record<Verdict, string> = {
  INTERFERENCE_NOT_NATURAL: "var(--bad)",
  INTERFERENCE_CAUSE_UNCERTAIN: "var(--warn)",
  NATURAL_RISK: "var(--natural)",
  NO_KNOWN_ISSUE: "var(--ok)",
};

export const LEVEL_TEXT: Record<AircraftLevel | NoticeLevel | SunLevel, string> = {
  ALARM: "Alarm",
  NORMAL: "Normal",
  LOW_COVERAGE: "Low coverage",
  NEW: "New",
  STANDING: "Standing",
  NONE: "None",
  ACTIVE: "Active",
  QUIET: "Quiet",
};
