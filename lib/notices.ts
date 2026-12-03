// Official notices (NOTAM) about GNSS interference, read from the notice pages with Keenable fetch.
// The model picks out the rows; positions, radii and times are parsed here in code. Server only.

import fs from "fs";
import path from "path";
import { APP, NOTICE_PAGES } from "../config/app";
import { RULE } from "../config/rule";
import { haversineKm, KeenableError, keyed, kFetch, kPost, type KFetchResult } from "./keenable";
import type { Notice, NoticeEvidence, NoticesData } from "./types";

// ---------- settings for this file (the team's to set; move to config/app.ts if wanted) ----------

/** Reading six pages into typed rows took 14 s when measured, so this call gets longer than a search. */
const NOTICE_FETCH_TIMEOUT_MS = 60_000;
/** A live answer waits this long for a refresh, then uses the saved file while the refresh finishes. */
const LIVE_REFRESH_WAIT_MS = 4_000;
const NM_TO_KM = 1.852;
const DAY_MS = 86_400_000;
const SOURCE_LABEL = "Official notice pages read with Keenable fetch";
/** The time machine probe asks for the Swedish page as it stood at this moment. */
const TIME_MACHINE_AS_OF = "2026-11-22T13:00:00Z";
const TIME_MACHINE_COUNTRY = "Sweden";
const TIME_MACHINE_MAX_CHARS = 200_000;
/** A replay answer waits this long for the old page copies, then uses today's file alone. */
const TIME_MACHINE_WAIT_MS = 5_000;
/** An old copy is used only if Keenable collected it within this many days before the moment asked about. */
const TIME_MACHINE_MAX_COPY_AGE_DAYS = 7;
/** Answers with these statuses mean the feature is closed to this key; it is not tried again in this process. */
const TIME_MACHINE_CLOSED_STATUSES = [401, 402, 403, 404];
const TIME_MACHINE_CACHE_MAX = 300;
const SOURCE_LABEL_AS_OF =
  "Official notice pages read with Keenable fetch, and as they stood at the moment asked about with Keenable Time Machine";

const PROMPT =
  "List only the notices (NOTAM) about GNSS or GPS interference, jamming or spoofing. " +
  "Copy every field exactly as printed on the page and do not reformat anything. " +
  "notam_number: the number in brackets at the end of the notice, such as A1362/26. " +
  "valid_from and valid_to: the FROM and TO values as printed. " +
  "text: the full notice text. " +
  "position_text: the coordinates as printed, such as 600621N 0170327E, or an empty string when the notice gives none. " +
  "radius_nm: the radius in nautical miles as a number, or null when the notice gives none.";

const SCHEMA = {
  type: "object",
  properties: {
    notices: {
      type: "array",
      items: {
        type: "object",
        properties: {
          notam_number: { type: "string" },
          valid_from: { type: "string" },
          valid_to: { type: "string" },
          text: { type: "string" },
          position_text: { type: "string" },
          radius_nm: { type: ["number", "null"] },
        },
        required: ["notam_number", "valid_from", "valid_to", "text", "position_text", "radius_nm"],
      },
    },
  },
  required: ["notices"],
} as const;

/** A row is about GNSS interference when it names the system and a problem with it. */
const ABOUT_GNSS = /\b(GNSS|GPS)\b/i;
const ABOUT_PROBLEM = /INTERFERENCE|JAMMING|SPOOFING|UNRELIABLE|INTERRUPTION|OUTAGE/i;

// ---------- parsing, in code ----------

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

function isoUtc(y: number, mo: number, d: number, h: number, mi: number): string | null {
  const t = Date.UTC(y, mo, d, h, mi);
  const back = new Date(t);
  if (Number.isNaN(t) || back.getUTCMonth() !== mo || back.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return back.toISOString().replace(".000Z", "Z");
}

/**
 * A NOTAM time as ISO UTC, or null for PERM and for anything unreadable.
 * Forms handled: "22NOV26 1234", "22NOV26 1234 EST" (EST marks an estimated end),
 * "2611221234" (YYMMDDHHMM, with or without EST) and ISO strings.
 */
export function parseNotamTime(raw: string): string | null {
  const s = (raw ?? "").toUpperCase().replace(/\*/g, " ").trim();
  if (!s || s.includes("PERM")) return null;
  let m = s.match(/(?<!\d)(\d{2})\s*([A-Z]{3})\s*(\d{4}|\d{2})\s+(\d{2}):?(\d{2})(?!\d)/);
  if (m && MONTHS[m[2]] !== undefined) {
    const y = m[3].length === 4 ? Number(m[3]) : 2000 + Number(m[3]);
    return isoUtc(y, MONTHS[m[2]], Number(m[1]), Number(m[4]), Number(m[5]));
  }
  m = s.match(/(?<!\d)(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?!\d)/);
  if (m) return isoUtc(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) return new Date(t).toISOString().replace(".000Z", "Z");
  }
  return null;
}

/** Every position in the text. "600621N 0170327E" is 60 deg 06 min 21 s N, 017 deg 03 min 27 s E. */
export function parsePositions(text: string): { lat: number; lon: number }[] {
  const re = /(?<!\d)(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?\s*([NS])\s*(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?\s*([EW])\b/g;
  const out: { lat: number; lon: number }[] = [];
  for (const m of (text ?? "").toUpperCase().matchAll(re)) {
    const latMin = Number(m[2]);
    const latSec = m[3] ? Number(m[3]) : 0;
    const lonMin = Number(m[6]);
    const lonSec = m[7] ? Number(m[7]) : 0;
    if (latMin >= 60 || latSec >= 60 || lonMin >= 60 || lonSec >= 60) continue;
    const lat = (Number(m[1]) + latMin / 60 + latSec / 3600) * (m[4] === "S" ? -1 : 1);
    const lon = (Number(m[5]) + lonMin / 60 + lonSec / 3600) * (m[8] === "W" ? -1 : 1);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({ lat: round(lat, 5), lon: round(lon, 5) });
  }
  return out;
}

/** The radius in km: "RADIUS 95NM" or "5KM RADIUS". Nautical miles are multiplied by 1.852. */
export function parseRadiusKm(text: string): number | null {
  const t = (text ?? "").toUpperCase();
  const m =
    t.match(/RADIUS\s*(?:OF\s*)?(\d+(?:\.\d+)?)\s*(NM|KM|M)\b/) ??
    t.match(/(?<![\d.])(\d+(?:\.\d+)?)\s*(NM|KM|M)\s*RADIUS/);
  if (!m) return null;
  const n = Number(m[1]);
  const km = m[2] === "NM" ? n * NM_TO_KM : m[2] === "KM" ? n : n / 1000;
  return round(km, 2);
}

function round(v: number, places: number): number {
  const f = 10 ** places;
  return Math.round(v * f) / f;
}

interface PageRow {
  id: string;
  from: string;
  to: string;
  text: string;
}

/** A NOTAM time as printed: "22NOV26 1234" or "2611221234". */
const TIME_AS_PRINTED = "(?:\\d{2}\\s?[A-Z]{3}\\s?\\d{2}\\s+\\d{4}|\\d{10})";
const ROW_END = new RegExp(
  `FROM:\\s*(${TIME_AS_PRINTED})\\s*TO:\\s*(PERM|${TIME_AS_PRINTED}(?:\\s*EST)?)\\s*\\(\\s*([A-Z]\\d{3,4}\\/\\d{2})\\s*\\)(?:\\s*(SCHEDULE:(?:(?!SNOWTAM)[^+|¶—])*))?`,
  "g",
);

/**
 * The notice rows in a page text. Two layouts are handled:
 *   Keenable fetch:        "| + | TEXT **FROM:** 22NOV26 1234** TO:** 31DEC26 1500 EST (A1362/26) SCHEDULE: ... |" on one line
 *   Keenable Time Machine: "+ TEXT FROM: 22NOV26 1234** TO:** 31DEC26 1500 EST (A1362/26) SCHEDULE: ...  + NEXT" in one run of text
 * A row ends at "FROM: time TO: time (number)". Its text starts after the last "+" marker before that,
 * or at the start of its line when there is no marker.
 */
export function rowsInContent(content: string): Map<string, PageRow> {
  const out = new Map<string, PageRow>();
  const flat = (content ?? "").replace(/\*/g, "").replace(/\r?\n/g, " ¶ ");
  let prevEnd = 0;
  for (const m of flat.matchAll(ROW_END)) {
    const start = m.index ?? 0;
    let body = flat.slice(prevEnd, start);
    prevEnd = start + m[0].length;
    const lineStart = body.lastIndexOf("¶");
    if (lineStart >= 0) body = body.slice(lineStart + 1);
    const marks = [...body.matchAll(/(?:^|[\s|])\+(?=[\s|])/g)];
    if (marks.length) {
      const last = marks[marks.length - 1];
      body = body.slice((last.index ?? 0) + last[0].length);
    } else {
      const gap = body.lastIndexOf("  ");
      if (gap >= 0 && body.slice(gap).trim()) body = body.slice(gap);
    }
    const tidy = (x: string) => x.replace(/[|¶]/g, " ").replace(/\s+/g, " ").trim();
    body = tidy(body).replace(/^[-—\s]+/, "");
    const schedule = tidy(m[4] ?? "");
    if (!body) continue;
    out.set(m[3], { id: m[3], from: m[1].trim(), to: m[2].trim(), text: schedule ? `${body} ${schedule}` : body });
  }
  return out;
}

function cleanText(s: string): string {
  return s
    .replace(/\*\*\s*FROM:[\s\S]*$/i, "")
    .replace(/\sFROM:\s*\d{2}\s?[A-Z]{3}\s?\d{2}\s+\d{4}[\s\S]*$/, "")
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface ModelRow {
  notam_number?: unknown;
  valid_from?: unknown;
  valid_to?: unknown;
  text?: unknown;
  position_text?: unknown;
  radius_nm?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

type Page = (typeof NOTICE_PAGES)[number];

/**
 * The pages named "...-fr.htm" are framesets with no text of their own; the notices are
 * in the main frame, which has the same name without "-fr".
 */
export function readableUrl(url: string): string {
  return url.replace(/-fr\.htm$/i, ".htm");
}

function buildNotice(page: Page, sourceUrl: string, id: string, from: string, to: string, text: string, modelPos: string, modelRadiusNm: number | null): Notice | string {
  const validFrom = parseNotamTime(from);
  if (!validFrom) return `${page.country} ${id}: start time not readable ("${from}")`;
  const body = cleanText(text);
  const notice: Notice = {
    id,
    country: page.country,
    valid_from: validFrom,
    valid_to: parseNotamTime(to),
    text: body,
    source_url: sourceUrl,
  };
  const positions = parsePositions(body).length ? parsePositions(body) : parsePositions(modelPos);
  const radiusKm = parseRadiusKm(body) ?? (modelRadiusNm !== null && modelRadiusNm > 0 ? round(modelRadiusNm * NM_TO_KM, 2) : null);
  if (positions.length >= 1 && radiusKm !== null) {
    notice.lat = positions[0].lat;
    notice.lon = positions[0].lon;
    notice.radius_km = radiusKm;
  } else if (positions.length >= 3) {
    const lats = positions.map((p) => p.lat);
    const lons = positions.map((p) => p.lon);
    notice.bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  } else {
    notice.bbox = [page.bbox[0], page.bbox[1], page.bbox[2], page.bbox[3]];
  }
  return notice;
}

/** Notices from one page result. Rows come from the model; fields are read from the page text when the row is found there. */
export function noticesFromPage(page: Page, result: KFetchResult): { notices: Notice[]; warnings: string[]; fromModel: number; fromText: number } {
  const warnings: string[] = [];
  const notices = new Map<string, Notice>();
  const content = typeof result.content === "string" ? result.content : "";
  const pageRows = rowsInContent(content);
  const structured = (result.structured ?? {}) as { notices?: ModelRow[] };
  const modelRows = Array.isArray(structured.notices) ? structured.notices : [];
  let fromModel = 0;
  let fromText = 0;

  for (const row of modelRows) {
    const idMatch = str(row.notam_number).toUpperCase().match(/[A-Z]\d{3,4}\/\d{2}/);
    if (!idMatch) {
      warnings.push(`${page.country}: a row with no readable number was dropped ("${str(row.notam_number)}")`);
      continue;
    }
    const id = idMatch[0];
    const onPage = pageRows.get(id);
    if (content && !content.includes(id)) {
      warnings.push(`${page.country} ${id}: returned by the model but not found in the page text; dropped`);
      continue;
    }
    const radius = typeof row.radius_nm === "number" ? row.radius_nm : null;
    const built = onPage
      ? buildNotice(page, result.url, id, onPage.from, onPage.to, onPage.text, str(row.position_text), radius)
      : buildNotice(page, result.url, id, str(row.valid_from), str(row.valid_to), str(row.text), str(row.position_text), radius);
    if (typeof built === "string") warnings.push(built);
    else if (!notices.has(id)) {
      notices.set(id, built);
      fromModel++;
    }
  }

  // Rows the model left out but the page text plainly has.
  for (const row of pageRows.values()) {
    if (notices.has(row.id)) continue;
    if (!ABOUT_GNSS.test(row.text) || !ABOUT_PROBLEM.test(row.text)) continue;
    const built = buildNotice(page, result.url, row.id, row.from, row.to, row.text, "", null);
    if (typeof built === "string") warnings.push(built);
    else {
      notices.set(row.id, built);
      fromText++;
    }
  }
  return { notices: [...notices.values()], warnings, fromModel, fromText };
}

// ---------- the saved file ----------

function noticesFile(): string {
  return path.join(process.cwd(), "public", "data", "notices.json");
}

let fileCache: { mtimeMs: number; data: NoticesData } | null = null;

/** The saved notices, or null when the file has not been written yet. */
export function loadNotices(): NoticesData | null {
  const file = noticesFile();
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (fileCache && fileCache.mtimeMs === mtimeMs) return fileCache.data;
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as NoticesData;
  fileCache = { mtimeMs, data };
  return data;
}

function pageError(e: KFetchResult["error"]): string {
  if (!e) return "no content returned";
  if (typeof e === "string") return e;
  return [e.code, e.message].filter(Boolean).join(": ") || "page could not be read";
}

export interface RefreshReport {
  data: NoticesData;
  warnings: string[];
  seconds: number;
  rowsFromModel: number;
  rowsFromText: number;
}

/**
 * One Keenable fetch for every page in NOTICE_PAGES, parsed and written to public/data/notices.json.
 * A page that cannot be read is recorded with ok: false; its rows from the previous file are kept.
 * Throws, and leaves the file alone, when the call fails or no page can be read.
 */
export async function refreshNotices(): Promise<RefreshReport> {
  const started = Date.now();
  const urls = NOTICE_PAGES.map((p) => readableUrl(p.url));
  const res = await kFetch(
    {
      urls,
      content: { prompt: PROMPT, schema: SCHEMA },
      retrieval: { max_age_hours: APP.NOTICE_REFRESH_MINUTES / 60 },
    },
    { timeoutMs: NOTICE_FETCH_TIMEOUT_MS, retries: 1 },
  );

  const previous = loadNotices();
  const pages: NoticesData["pages"] = [];
  const notices: Notice[] = [];
  const warnings: string[] = [];
  let okPages = 0;
  let rowsFromModel = 0;
  let rowsFromText = 0;

  NOTICE_PAGES.forEach((page, i) => {
    const url = urls[i];
    const result = res.results.find((r) => r.url === url) ?? res.results[i];
    const readable = result && !result.error && (result.structured !== undefined || typeof result.content === "string");
    if (!result || !readable) {
      const kept = previous ? previous.notices.filter((n) => n.source_url === url) : [];
      const why = pageError(result?.error);
      pages.push({ url, country: page.country, ok: false, error: kept.length ? `${why}; ${kept.length} rows kept from the read at ${previous?.fetched_at}` : why });
      notices.push(...kept);
      return;
    }
    const parsed = noticesFromPage(page, { ...result, url });
    okPages++;
    rowsFromModel += parsed.fromModel;
    rowsFromText += parsed.fromText;
    warnings.push(...parsed.warnings);
    notices.push(...parsed.notices);
    pages.push({ url, country: page.country, ok: true });
  });

  if (okPages === 0) throw new Error("No notice page could be read: " + pages.map((p) => `${p.country}: ${p.error}`).join("; "));

  notices.sort((a, b) => a.country.localeCompare(b.country) || a.valid_from.localeCompare(b.valid_from) || a.id.localeCompare(b.id));
  const data: NoticesData = { fetched_at: new Date().toISOString(), pages, notices };

  const file = noticesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
  fileCache = null;

  return { data, warnings, seconds: (Date.now() - started) / 1000, rowsFromModel, rowsFromText };
}

let refreshing: Promise<unknown> | null = null;
let lastRefreshFailedAt = 0;
/** After a failed refresh, wait this long before trying again. */
const REFRESH_RETRY_MS = 60_000;

/** Refresh if stale. Waits a short time only; never throws. */
async function refreshIfStale(): Promise<void> {
  const saved = loadNotices();
  const age = saved ? Date.now() - Date.parse(saved.fetched_at) : Infinity;
  if (age < APP.NOTICE_REFRESH_MINUTES * 60_000) return;
  if (!refreshing && Date.now() - lastRefreshFailedAt >= REFRESH_RETRY_MS) {
    refreshing = refreshNotices()
      .catch(() => {
        lastRefreshFailedAt = Date.now();
      })
      .finally(() => {
        refreshing = null;
      });
  }
  if (!refreshing) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, saved ? LIVE_REFRESH_WAIT_MS : NOTICE_FETCH_TIMEOUT_MS);
  });
  await Promise.race([refreshing, limit]);
  if (timer) clearTimeout(timer);
}

// ---------- the function in CONTRACTS.md ----------

export function covers(n: Notice, lat: number, lon: number): boolean {
  if (n.lat !== undefined && n.lon !== undefined && n.radius_km !== undefined) {
    return haversineKm(lat, lon, n.lat, n.lon) <= n.radius_km;
  }
  if (n.bbox) {
    const [west, south, east, north] = n.bbox;
    return lon >= west && lon <= east && lat >= south && lat <= north;
  }
  return false;
}

export function validAt(n: Notice, at: Date): boolean {
  const t = at.getTime();
  if (Date.parse(n.valid_from) > t) return false;
  return n.valid_to === null || t <= Date.parse(n.valid_to);
}

// ---------- pages as they stood (Keenable Time Machine; needs a key) ----------

export interface AsOfRead {
  /** GNSS notices listed on the old copies */
  notices: Notice[];
  /** one entry per page: which copy Keenable had at that moment */
  copies: { country: string; url: string; status: string; acquired_at: string | null; used: boolean }[];
}

const asOfCache = new Map<string, Promise<AsOfRead | null>>();
let timeMachineClosed = false;

/**
 * The notice pages as Keenable had stored them at `at`: one Time Machine call for every page.
 * Null when there is no key, the feature is closed to the key, or the call fails. Never throws.
 * A copy collected after `at`, or more than TIME_MACHINE_MAX_COPY_AGE_DAYS before it, is not used.
 */
export function noticePagesAsOf(at: Date): Promise<AsOfRead | null> {
  if (!keyed() || timeMachineClosed || at.getTime() > Date.now()) return Promise.resolve(null);
  const asOf = at.toISOString();
  const had = asOfCache.get(asOf);
  if (had) return had;
  const p = (async (): Promise<AsOfRead | null> => {
    try {
      const urls = NOTICE_PAGES.map((page) => readableUrl(page.url));
      const res = await kPost<{ results?: Array<Record<string, unknown>> }>(
        "/v1/time-machine/fetch",
        null,
        { urls, as_of: asOf, content: { max_chars: TIME_MACHINE_MAX_CHARS } },
        { retries: 1 },
      );
      const results = Array.isArray(res?.results) ? res.results : [];
      const bare = (u: unknown) => (typeof u === "string" ? u.replace(/^https?:\/\/(www\.)?/i, "") : "");
      const read: AsOfRead = { notices: [], copies: [] };
      NOTICE_PAGES.forEach((page, i) => {
        const r = results.find((x) => bare(x.url) === bare(urls[i])) ?? (results.length === urls.length ? results[i] : undefined);
        const content = r && typeof r.content === "string" ? r.content : "";
        const acquired = r && typeof r.acquired_at === "string" ? r.acquired_at : null;
        const age = acquired ? at.getTime() - Date.parse(acquired) : NaN;
        const used = content !== "" && age >= 0 && age <= TIME_MACHINE_MAX_COPY_AGE_DAYS * DAY_MS;
        read.copies.push({
          country: page.country,
          url: urls[i],
          status: r && typeof r.status === "string" ? r.status : content ? "ok" : "not_captured",
          acquired_at: acquired,
          used,
        });
        if (!used) return;
        for (const row of rowsInContent(content).values()) {
          if (!ABOUT_GNSS.test(row.text) || !ABOUT_PROBLEM.test(row.text)) continue;
          const built = buildNotice(page, urls[i], row.id, row.from, row.to, row.text, "", null);
          if (typeof built !== "string") read.notices.push(built);
        }
      });
      return read;
    } catch (e) {
      if (e instanceof KeenableError && TIME_MACHINE_CLOSED_STATUSES.includes(e.status)) timeMachineClosed = true;
      asOfCache.delete(asOf);
      return null;
    }
  })();
  asOfCache.set(asOf, p);
  if (asOfCache.size > TIME_MACHINE_CACHE_MAX) {
    const oldest = asOfCache.keys().next().value;
    if (oldest !== undefined) asOfCache.delete(oldest);
  }
  return p;
}

/**
 * Notices that cover the point and are valid at `at`.
 * NEW when a covering notice took effect within RULE.NOTICE_NEW_DAYS before `at`,
 * STANDING when covering notices exist but all are older, else NONE.
 * live=true refreshes the saved file through Keenable first when it is older than
 * APP.NOTICE_REFRESH_MINUTES; if the refresh fails or is slow the saved file is used.
 * live=false, with a key: the pages as they stood at `at` are also read with Keenable Time Machine,
 * and notices listed then but gone from the pages today are added. If that read fails, is closed
 * to the key, or is slow, the saved file alone is used, as without a key.
 * Throws only when there is no saved file at all: the notices are then unavailable.
 */
export async function noticesAt(lat: number, lon: number, at: Date, live: boolean): Promise<NoticeEvidence> {
  if (live) await refreshIfStale();
  const data = loadNotices();
  if (!data) throw new Error("Official notices are unavailable: public/data/notices.json has not been written");

  let listed: Notice[] = data.notices;
  let source = SOURCE_LABEL;
  if (!live) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TIME_MACHINE_WAIT_MS);
    });
    const then = await Promise.race([noticePagesAsOf(at), limit]);
    if (timer) clearTimeout(timer);
    if (then && then.copies.some((c) => c.used)) {
      const gone = then.notices.filter((n) => !data.notices.some((b) => b.country === n.country && b.id === n.id));
      listed = [...data.notices, ...gone];
      source = SOURCE_LABEL_AS_OF;
    }
  }

  const rows = listed
    .filter((n) => covers(n, lat, lon) && validAt(n, at))
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from));
  const newWindow = RULE.NOTICE_NEW_DAYS * DAY_MS;
  const isNew = rows.some((n) => at.getTime() - Date.parse(n.valid_from) <= newWindow);
  return {
    level: rows.length === 0 ? "NONE" : isNew ? "NEW" : "STANDING",
    rows,
    fetched_at: data.fetched_at,
    source,
  };
}

// ---------- time machine probe (needs a key; Early Access) ----------

function timeMachineFile(): string {
  return path.join(process.cwd(), "data", "keenable-timemachine.json");
}

let probing: Promise<void> | null = null;

/**
 * One probe of POST /v1/time-machine/fetch: the Swedish notice page as it stood at TIME_MACHINE_AS_OF.
 * Runs only with a key and only when data/keenable-timemachine.json does not exist yet.
 * The outcome is saved whatever it is; 403 time_machine_not_enabled is an expected outcome. Never throws.
 */
export function probeTimeMachineOnce(): Promise<void> {
  if (!keyed() || fs.existsSync(timeMachineFile())) return Promise.resolve();
  if (probing) return probing;
  probing = (async () => {
    const page = NOTICE_PAGES.find((p) => p.country === TIME_MACHINE_COUNTRY);
    if (!page) return;
    const url = readableUrl(page.url);
    const outcome: Record<string, unknown> = { probed_at: new Date().toISOString(), url, as_of: TIME_MACHINE_AS_OF };
    try {
      const res = await kPost<{ results?: Array<Record<string, unknown>> }>(
        "/v1/time-machine/fetch",
        null,
        { urls: [url], as_of: TIME_MACHINE_AS_OF, content: { max_chars: TIME_MACHINE_MAX_CHARS } },
        { retries: 0 },
      );
      const first = Array.isArray(res?.results) ? res.results[0] : undefined;
      const content = first && typeof first.content === "string" ? first.content : "";
      outcome.ok = true;
      outcome.http_status = 200;
      if (first) {
        const rest: Record<string, unknown> = { ...first };
        delete rest.content;
        outcome.page = rest;
        outcome.content_chars = content.length;
      } else {
        outcome.raw = res;
      }
      outcome.gnss_rows = [...rowsInContent(content).values()].filter((r) => ABOUT_GNSS.test(r.text) && ABOUT_PROBLEM.test(r.text));
    } catch (e) {
      outcome.ok = false;
      if (e instanceof KeenableError) {
        outcome.http_status = e.status;
        outcome.code = e.code;
        outcome.message = e.message;
      } else {
        outcome.message = e instanceof Error ? e.message : String(e);
      }
    }
    try {
      fs.mkdirSync(path.dirname(timeMachineFile()), { recursive: true });
      fs.writeFileSync(timeMachineFile(), JSON.stringify(outcome, null, 2));
    } catch {
      // the probe is a record only; a write failure must not surface anywhere
    }
  })().finally(() => {
    probing = null;
  });
  return probing;
}
