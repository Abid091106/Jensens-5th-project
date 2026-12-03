// Keenable client: search and fetch, keyless or with a key, throttled. Server only.
// The key is read from process.env on every call and is never logged.

import fs from "fs";
import path from "path";
import { APP, REGIONS, SEARCH_QUERIES, SOURCE_KEYWORDS } from "../config/app";
import type { Source, SourcesData } from "./types";

// ---------- settings for this file (the team's to set; move to config/app.ts if wanted) ----------

const BASE = "https://api.keenable.ai";
/** One call is abandoned after this long. */
const CALL_TIMEOUT_MS = 15_000;
/** Extra tries after a 429, a 5xx or a network error. */
const MAX_RETRIES = 2;
/** A Retry-After longer than this is treated as a failure, not waited out. */
const MAX_RETRY_WAIT_MS = 30_000;
/** Live sources must come back within this, or the answer carries none. */
const LIVE_LIMIT_MS = 2_500;
/** Sources attached to one answer. */
const MAX_SOURCES = 6;
/** Replay answers attach sources published at most this many days before the moment asked about. */
const SOURCE_RECENT_DAYS = 30;
/** ...and only from regions whose centre is within this distance of the point. */
const SOURCE_NEAR_KM = 450;

/** False for results whose title is a file path, a site's home page or a template placeholder. */
function readableTitle(title: string): boolean {
  const t = title.trim();
  if (t.length < 12) return false;
  if (/^(title|presentation template|notams?)$/i.test(t)) return false;
  if (/\.(pdf|docx?|pptx?)\b/i.test(t)) return false;
  if (t.includes("/") && !t.includes(" ")) return false;
  if (/\bhome\s*$/i.test(t)) return false;
  return true;
}
const DEFAULT_MAX_RESULTS = 10;
/** Snippets are cut to this length after filtering. */
const SNIPPET_CHARS = 300;

/** Queries per region, as indexes into SEARCH_QUERIES: [English, local language, third for replays]. */
const REGION_QUERIES: Record<string, [number, number, number]> = {
  stockholm: [1, 4, 7],
  aland: [3, 5, 0],
  gotland: [3, 4, 0],
  gulf_of_finland: [2, 5, 7],
  estonia: [0, 6, 2],
  baltic_south: [0, 7, 3],
  lapland: [7, 5, 2],
};

/**
 * Place names per region, lower case, matched at the start of a word so that
 * inflected forms count ("Helsingin", "Gotlands"). `places` outweigh `wide`.
 */
const REGION_WORDS: Record<string, { places: string[]; wide: string[] }> = {
  stockholm: {
    places: ["stockholm", "tukholma", "arlanda", "uppsala", "bromma", "mälardalen", "norrtälje"],
    wide: ["sweden", "swedish", "sverige", "svensk", "ruotsi", "rootsi", "schweden"],
  },
  aland: {
    places: ["åland", "aland", "ahvenanmaa", "ahvenamaa", "mariehamn", "maarianhamina"],
    wide: [],
  },
  gotland: {
    places: ["gotland", "gotlanti", "visby", "ojamaa"],
    wide: [],
  },
  gulf_of_finland: {
    places: ["helsinki", "helsing", "gulf of finland", "suomenlah", "finska viken", "soome laht", "vantaa", "porvoo", "kotka", "lappeenranta"],
    wide: ["finland", "finnish", "suomi", "suome", "soome", "finsk"],
  },
  estonia: {
    places: ["tallinn", "tartu", "narva", "pärnu", "saaremaa"],
    wide: ["estonia", "eesti", "estland", "virossa", "viron"],
  },
  baltic_south: {
    places: ["bornholm", "gdańsk", "gdansk", "riga", "vilnius", "klaipėda", "klaipeda", "liepāja", "liepaja"],
    wide: ["baltic sea", "baltic", "östersjön", "itämer", "läänemer", "latvia", "lithuania", "poland"],
  },
  lapland: {
    places: ["lapland", "lappland", "lappi", "lapin", "rovaniemi", "kittilä", "ivalo", "kiruna", "tromsø", "finnmark"],
    wide: [],
  },
};
const PLACE_WEIGHT = 3;
const WIDE_WEIGHT = 1;

const SOCIAL_DOMAINS = [
  "bsky.app", "x.com", "twitter.com", "linkedin.com", "reddit.com", "facebook.com", "threads.net",
  "t.me", "youtube.com", "youtu.be", "instagram.com", "tiktok.com", "mastodon.social", "mstdn.social",
  "mas.to", "mastodon.online", "fosstodon.org", "infosec.exchange",
];
const OFFICIAL_DOMAINS = [
  "transportstyrelsen.se", "lfv.se", "traficom.fi", "fintraffic.fi", "ais.fi", "easa.europa.eu",
  "eurocontrol.int", "icao.int", "transpordiamet.ee", "eans.ee", "lgs.lv", "caa.lv", "oronavigacija.lt",
  "avinor.no", "luftfartstilsynet.no", "trafikstyrelsen.dk", "sjofartsverket.se", "pts.se", "msb.se",
  "regeringen.se", "valtioneuvosto.fi", "europa.eu", "nato.int", "itu.int", "riksdagen.se", "ttja.ee",
  "maanmittauslaitos.fi", "forsvarsmakten.se", "puolustusvoimat.fi", "raja.fi",
];
/** Live maps and trackers: pages that change every day and are not articles. Kind "other". */
const TRACKER_DOMAINS = ["gpsinterference.com", "gpsjam.org", "flysafe.zone", "flyaway.live"];
const OFFICIAL_HOST = /(^|\.)(gov|mil)(\.[a-z]{2})?$|\.gouv\.[a-z]{2}$|(^|\.)gov\.[a-z]{2}$|(^|\.)govt\.[a-z]{2}$/;

// ---------- raw shapes ----------

export interface KSearchResult {
  title?: string | null;
  url: string;
  description?: string | null;
  snippet?: string | null;
  published_at?: string | null;
  acquired_at?: string | null;
}
export interface KSearchResponse {
  query?: string;
  mode?: string;
  warning?: string;
  results: KSearchResult[];
}
export interface KSearchBody {
  query: string;
  max_results?: number;
  /** ISO time; results acquired after it are excluded */
  query_time?: string;
}

export interface KPageError {
  status?: number;
  code?: string;
  message?: string;
}
export interface KFetchResult {
  url: string;
  title?: string | null;
  content?: string | null;
  structured?: unknown;
  error?: KPageError | string;
  total_chars?: number;
  truncated?: boolean;
}
export interface KFetchResponse {
  results: KFetchResult[];
}
export interface KFetchBody {
  urls: string[];
  content?: { prompt?: string; schema?: unknown; max_chars?: number };
  retrieval?: { max_age_hours?: number };
}

export interface KCallOpts {
  timeoutMs?: number;
  retries?: number;
  /** extra request headers, such as Idempotency-Key; they cannot replace the key or title header */
  headers?: Record<string, string>;
}

export class KeenableError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "KeenableError";
    this.status = status;
    this.code = code;
  }
}

// ---------- key, throttle, transport ----------

/** The key, or "" when none is set. Read at call time so a key added later is picked up. */
function apiKey(): string {
  return (process.env.KEENABLE_API_KEY ?? "").trim();
}

export function keyed(): boolean {
  return apiKey() !== "";
}

const GAP_MS = Math.ceil(1000 / APP.KEENABLE_MAX_PER_SECOND);
let nextSlot = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Calls start at least GAP_MS apart, across everything in this process. */
async function takeSlot(): Promise<void> {
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + GAP_MS;
  if (slot > now) await sleep(slot - now);
}

function holdAll(ms: number): void {
  nextSlot = Math.max(nextSlot, Date.now() + ms);
}

function retryAfterMs(res: Response): number {
  const h = res.headers.get("retry-after");
  if (!h) return 1000;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(h);
  return Number.isNaN(when) ? 1000 : Math.max(0, when - Date.now());
}

/**
 * POST to Keenable with a path of our choosing. `needsKey` paths throw when no key is set.
 * Used by search, fetch, monitors and the time machine probe.
 */
export async function kPost<T>(
  keyedPath: string,
  publicPath: string | null,
  body: unknown,
  opts: KCallOpts = {},
): Promise<T> {
  return kRequest<T>("POST", keyedPath, publicPath, body, opts);
}

export async function kGet<T>(keyedPath: string, opts: KCallOpts = {}): Promise<T> {
  return kRequest<T>("GET", keyedPath, null, undefined, opts);
}

async function kRequest<T>(
  method: "GET" | "POST",
  keyedPath: string,
  publicPath: string | null,
  body: unknown,
  opts: KCallOpts,
): Promise<T> {
  const key = apiKey();
  if (!key && !publicPath) {
    throw new KeenableError(401, "no_key", `Keenable ${keyedPath} needs KEENABLE_API_KEY`);
  }
  const url = BASE + (key ? keyedPath : publicPath);
  const headers: Record<string, string> = { ...(opts.headers ?? {}), Accept: "application/json" };
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (key) headers["X-API-Key"] = key;
  else headers["X-Keenable-Title"] = APP.KEENABLE_TITLE;

  const retries = opts.retries ?? MAX_RETRIES;
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;

  for (let attempt = 0; ; attempt++) {
    await takeSlot();
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch (e) {
      if (attempt < retries) continue;
      const why = e instanceof Error ? e.name : "error";
      throw new KeenableError(0, why === "TimeoutError" ? "timeout" : "network", `Keenable ${keyedPath} did not answer (${why})`);
    }

    if (res.status === 429) {
      const wait = retryAfterMs(res);
      if (attempt < retries && wait <= MAX_RETRY_WAIT_MS) {
        holdAll(wait);
        continue;
      }
      throw new KeenableError(429, "rate_limited", `Keenable rate limit reached; retry after ${Math.ceil(wait / 1000)} s`);
    }
    if (res.status >= 500 && attempt < retries) {
      await sleep(300 * (attempt + 1));
      continue;
    }

    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const j = (json ?? {}) as { code?: string; message?: string; error?: string };
      throw new KeenableError(res.status, j.code ?? "http_error", `Keenable ${keyedPath} answered ${res.status}: ${j.message ?? j.error ?? "no message"}`);
    }
    return json as T;
  }
}

/** Low-level search. Keyless or keyed, chosen at call time. */
export async function kSearch(body: KSearchBody, opts: KCallOpts = {}): Promise<KSearchResponse> {
  const out = await kPost<KSearchResponse>("/v1/search", "/v1/search/public", body, opts);
  return { ...out, results: Array.isArray(out?.results) ? out.results : [] };
}

/** Low-level fetch. Keyless takes 1-10 URLs, keyed 1-20. Rejects query_time. */
export async function kFetch(body: KFetchBody, opts: KCallOpts = {}): Promise<KFetchResponse> {
  const out = await kPost<KFetchResponse>("/v1/fetch", "/v1/fetch/public", body, opts);
  return { ...out, results: Array.isArray(out?.results) ? out.results : [] };
}

// ---------- geography ----------

export type Region = (typeof REGIONS)[number];

const EARTH_KM = 6371;
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function regionByKey(key: string): Region | undefined {
  return REGIONS.find((r) => r.key === key);
}

/** The region whose anchor is closest to the point. */
export function nearestRegion(lat: number, lon: number): Region {
  let best: Region = REGIONS[0];
  let bestKm = Infinity;
  for (const r of REGIONS) {
    const km = haversineKm(lat, lon, r.lat, r.lon);
    if (km < bestKm) {
      bestKm = km;
      best = r;
    }
  }
  return best;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const REGION_MATCHERS = REGIONS.map((r) => {
  const w = REGION_WORDS[r.key] ?? { places: [], wide: [] };
  const mk = (words: string[]) => words.map((x) => new RegExp(`(?<![\\p{L}])${escapeRe(x)}`, "iu"));
  return { key: r.key as string, places: mk(w.places), wide: mk(w.wide) };
});

/** The region whose place names appear in the text, or null when none does. */
export function regionOfText(text: string): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const m of REGION_MATCHERS) {
    let score = 0;
    for (const re of m.places) if (re.test(text)) score += PLACE_WEIGHT;
    for (const re of m.wide) if (re.test(text)) score += WIDE_WEIGHT;
    if (score > bestScore) {
      bestScore = score;
      best = m.key;
    }
  }
  return best;
}

// ---------- mapping to Source ----------

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function hostIs(domain: string, list: readonly string[]): boolean {
  return list.some((d) => domain === d || domain.endsWith("." + d));
}

export function kindOfDomain(domain: string): Source["kind"] {
  if (!domain) return "other";
  if (hostIs(domain, SOCIAL_DOMAINS) || /(^|\.)mastodon\./.test(domain) || /(^|\.)mstdn\./.test(domain)) return "social";
  if (hostIs(domain, OFFICIAL_DOMAINS) || OFFICIAL_HOST.test(domain)) return "official";
  if (hostIs(domain, TRACKER_DOMAINS)) return "other";
  return "news";
}

/** True when the title or snippet contains one of SOURCE_KEYWORDS. */
export function hasKeyword(title: string, snippet: string): boolean {
  const t = `${title}\n${snippet}`.toLowerCase();
  return SOURCE_KEYWORDS.some((k) => t.includes(k));
}

function tidy(s: string): string {
  return s.replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}

function cut(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…";
}

function isoOrNull(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : v;
}

/**
 * One raw result as a Source, or null when it has no usable URL or acquired time,
 * or when neither title nor snippet contains a keyword.
 */
export function toSource(r: KSearchResult, fallbackRegion: string): Source | null {
  const acquired = isoOrNull(r.acquired_at);
  const domain = domainOf(r.url ?? "");
  if (!acquired || !domain) return null;
  const title = tidy(r.title ?? "");
  const fullSnippet = tidy(r.snippet ?? r.description ?? "");
  if (!hasKeyword(title, fullSnippet)) return null;
  const regionKey = regionOfText(`${title}\n${fullSnippet}`) ?? fallbackRegion;
  const region = regionByKey(regionKey) ?? regionByKey(fallbackRegion) ?? REGIONS[0];
  const src: Source = {
    url: r.url,
    title: title || domain,
    domain,
    published_at: isoOrNull(r.published_at),
    acquired_at: acquired,
    kind: kindOfDomain(domain),
    region: region.key,
    lat: region.lat,
    lon: region.lon,
  };
  if (fullSnippet) src.snippet = cut(fullSnippet, SNIPPET_CHARS);
  return src;
}

/** The region a query is about: named in the query, else the first region. */
export function regionOfQuery(query: string): string {
  return regionOfText(query) ?? REGIONS[0].key;
}

function newestFirst(a: Source, b: Source): number {
  return Date.parse(b.acquired_at) - Date.parse(a.acquired_at);
}

/** One entry per URL, keeping the earliest acquired time seen. */
export function dedupe(list: Source[]): Source[] {
  const byUrl = new Map<string, Source>();
  for (const s of list) {
    const had = byUrl.get(s.url);
    if (!had || Date.parse(s.acquired_at) < Date.parse(had.acquired_at)) byUrl.set(s.url, s);
  }
  return [...byUrl.values()];
}

// ---------- the functions in CONTRACTS.md ----------

/** Search, filtered by SOURCE_KEYWORDS and mapped to Source. `region` overrides the fallback region. */
export async function search(
  query: string,
  opts: { queryTime?: string; maxResults?: number; region?: string } = {},
): Promise<Source[]> {
  const body: KSearchBody = { query, max_results: opts.maxResults ?? DEFAULT_MAX_RESULTS };
  if (opts.queryTime) body.query_time = opts.queryTime;
  const res = await kSearch(body);
  const fallback = opts.region ?? regionOfQuery(query);
  const out: Source[] = [];
  for (const r of res.results) {
    const s = toSource(r, fallback);
    if (s) out.push(s);
  }
  return out;
}

function queriesFor(regionKey: string, count: 2 | 3): string[] {
  const idx = REGION_QUERIES[regionKey] ?? [0, 7, 1];
  const out: string[] = [];
  for (const i of idx.slice(0, count)) {
    const q = SEARCH_QUERIES[i];
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

let fileCache: { mtimeMs: number; data: SourcesData } | null = null;

function sourcesFile(): string {
  return path.join(process.cwd(), "public", "data", "sources.json");
}

/** The saved backtest sources, or null when the file has not been built. */
export function loadSources(): SourcesData | null {
  const file = sourcesFile();
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (fileCache && fileCache.mtimeMs === mtimeMs) return fileCache.data;
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as SourcesData;
  fileCache = { mtimeMs, data };
  return data;
}

const liveCache = new Map<string, { at: number; list: Source[] }>();
const liveInFlight = new Map<string, Promise<Source[]>>();

function refreshLive(region: Region): Promise<Source[]> {
  const running = liveInFlight.get(region.key);
  if (running) return running;
  const p = (async () => {
    const queries = queriesFor(region.key, 2);
    const lists = await Promise.all(queries.map((q) => search(q, { region: region.key })));
    const list = dedupe(lists.flat()).filter((x) => readableTitle(x.title)).sort(newestFirst).slice(0, MAX_SOURCES);
    liveCache.set(region.key, { at: Date.now(), list });
    return list;
  })();
  liveInFlight.set(region.key, p);
  p.catch(() => undefined).finally(() => liveInFlight.delete(region.key));
  return p;
}

/**
 * Sources for an answer. Evidence only: this never throws.
 * live=false: saved sources with acquired_at <= at, nearest region first, newest first.
 * live=true: two searches for the nearest region, cached per region; an empty list when
 * they do not come back within LIVE_LIMIT_MS (the searches finish in the background and
 * fill the cache for the next request).
 */
export async function sourcesFor(lat: number, lon: number, at: Date, live: boolean): Promise<Source[]> {
  try {
    if (!live) {
      const data = loadSources();
      if (!data) return [];
      const cutoff = at.getTime();
      const km = new Map<string, number>();
      for (const r of REGIONS) km.set(r.key, haversineKm(lat, lon, r.lat, r.lon));
      // Knowable then: collected before the moment. Recent: published in the weeks before it,
      // so a years-old background document does not stand in for news. Near: the closest regions only.
      const recentMs = SOURCE_RECENT_DAYS * 24 * 3_600_000;
      return data.sources
        .filter((s) => {
          if (Date.parse(s.acquired_at) > cutoff || !readableTitle(s.title)) return false;
          if (!s.published_at) return false;
          const age = cutoff - Date.parse(s.published_at);
          return age >= 0 && age <= recentMs && (km.get(s.region) ?? Infinity) <= SOURCE_NEAR_KM;
        })
        .sort((a, b) => (km.get(a.region) ?? Infinity) - (km.get(b.region) ?? Infinity) || newestFirst(a, b))
        .slice(0, MAX_SOURCES);
    }

    const region = nearestRegion(lat, lon);
    const cached = liveCache.get(region.key);
    if (cached && Date.now() - cached.at < APP.SOURCES_CACHE_MINUTES * 60_000) return cached.list;

    const fresh = refreshLive(region).catch(() => [] as Source[]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<Source[]>((resolve) => {
      timer = setTimeout(() => resolve([]), LIVE_LIMIT_MS);
    });
    const out = await Promise.race([fresh, limit]);
    if (timer) clearTimeout(timer);
    return out;
  } catch {
    return [];
  }
}

/**
 * Receipt replay: three queries for the nearest region, each with query_time = at and
 * again with no query_time, all in parallel. Throws if a search fails, so the caller can refund.
 */
export async function replaySources(lat: number, lon: number, at: Date): Promise<{ then: Source[]; now: Source[] }> {
  const region = nearestRegion(lat, lon);
  const queries = queriesFor(region.key, 3);
  const queryTime = at.toISOString();
  const [thenLists, nowLists] = await Promise.all([
    Promise.all(queries.map((q) => search(q, { queryTime, region: region.key }))),
    Promise.all(queries.map((q) => search(q, { region: region.key }))),
  ]);
  return {
    then: dedupe(thenLists.flat()).filter((x) => readableTitle(x.title)).sort(newestFirst),
    now: dedupe(nowLists.flat()).filter((x) => readableTitle(x.title)).sort(newestFirst),
  };
}
