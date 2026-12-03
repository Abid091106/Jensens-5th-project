// The leak-free backtest. For every day in the display window and every query in SEARCH_QUERIES,
// search with query_time = the end of that day, so nothing collected later can come back.
// Writes public/data/sources.json and an audit file, data/keenable-replay.json.
// Run: npx tsx --env-file=.env.local scripts/build-replay.ts

import fs from "fs";
import path from "path";
import { APP, SEARCH_QUERIES } from "../config/app";
import { keyed, kSearch, regionOfQuery, toSource, type KSearchResult } from "../lib/keenable";
import type { Source, SourcesData } from "../lib/types";

// ---------- settings for this file (the team's to set; move to config/app.ts if wanted) ----------

const MAX_RESULTS = 10;
const DAY_MS = 86_400_000;
/**
 * "First post" and "first news article" look only at pages first collected on or after this moment
 * and also published on or after it. Without the second condition the first "news" found is an
 * article from July 2026 that Keenable happened to collect on 21 November.
 */
const EVENT_FROM = "2026-11-20T00:00:00Z";
/** ...and only at pages whose title or snippet names one of these places (lower case). */
const EVENT_PLACES = [
  "stockholm", "arlanda", "sweden", "åland", "gotland",
  "sverige", "tukholma", "ruotsi", "rootsi", "ahvenanmaa",
];

/** Query-string keys that only track the reader; dropped when comparing URLs. */
const TRACKING_PARAMS = /^(utm_|gaa_|fbclid$|gclid$|mc_cid$|mc_eid$)/i;

/** Raw answers are saved here so the file can be rebuilt with `--from-cache` and no new searches. */
const RAW_FILE = path.join(process.cwd(), "data", "keenable-replay-raw.json");

function canonical(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k);
    u.hash = "";
    return u.toString().replace(/\?$/, "");
  } catch {
    return url;
  }
}

interface Audit {
  day: string;
  query: string;
  query_time: string;
  results: number;
  kept: number;
  newest_acquired_at: string | null;
  leaks: number;
  published_after_query_time: number;
  ms: number;
  error?: string;
}

function daysInWindow(): string[] {
  const start = Date.parse(APP.DISPLAY_START + "T00:00:00Z");
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out: string[] = [];
  for (let t = start; t < today; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

async function main(): Promise<void> {
  const days = daysInWindow();
  const queries = [...SEARCH_QUERIES];
  console.log(`Backtest: ${days.length} days (${days[0]} to ${days[days.length - 1]}) x ${queries.length} queries = ${days.length * queries.length} searches, ${keyed() ? "with key" : "keyless"}, at most ${APP.KEENABLE_MAX_PER_SECOND} a second`);

  const fromCache = process.argv.includes("--from-cache");
  const rawSaved: { generated_at: string; seconds: number; keyed: boolean; searches: Record<string, KSearchResult[]> } | null = fromCache
    ? JSON.parse(fs.readFileSync(RAW_FILE, "utf8"))
    : null;
  const rawCache: Record<string, KSearchResult[]> = rawSaved ? rawSaved.searches : {};
  const rawOut: Record<string, KSearchResult[]> = {};
  if (fromCache) console.log(`Rebuilding from ${RAW_FILE}; no searches are sent`);

  const earliest = new Map<string, Source>();
  const namesPlace = new Map<string, boolean>();
  const audits: Audit[] = [];
  const leakRows: { url: string; acquired_at: string; query_time: string; query: string }[] = [];
  let undated = 0;

  const started = Date.now();
  const jobs: Promise<void>[] = [];
  for (const day of days) {
    for (const query of queries) {
      const queryTime = `${day}T23:59:59Z`;
      jobs.push(
        (async () => {
          const t0 = Date.now();
          const audit: Audit = { day, query, query_time: queryTime, results: 0, kept: 0, newest_acquired_at: null, leaks: 0, published_after_query_time: 0, ms: 0 };
          try {
            const cacheKey = `${queryTime}|${query}`;
            let res: { results: KSearchResult[] };
            if (fromCache) {
              if (!rawCache[cacheKey]) throw new Error("not in the saved raw file");
              res = { results: rawCache[cacheKey] };
            } else {
              res = await kSearch({ query, max_results: MAX_RESULTS, query_time: queryTime });
            }
            rawOut[cacheKey] = res.results;
            const cutoff = Date.parse(queryTime);
            const fallback = regionOfQuery(query);
            audit.results = res.results.length;
            for (const r of res.results) {
              const acquired = r.acquired_at ? Date.parse(r.acquired_at) : NaN;
              if (Number.isNaN(acquired)) {
                undated++;
                continue;
              }
              if (!audit.newest_acquired_at || acquired > Date.parse(audit.newest_acquired_at)) audit.newest_acquired_at = r.acquired_at ?? null;
              if (acquired > cutoff) {
                audit.leaks++;
                leakRows.push({ url: r.url, acquired_at: r.acquired_at ?? "", query_time: queryTime, query });
              }
              if (r.published_at && Date.parse(r.published_at) > cutoff) audit.published_after_query_time++;

              const s = toSource(r, fallback);
              if (!s) continue;
              audit.kept++;
              const key = canonical(s.url);
              const had = earliest.get(key);
              if (!had || Date.parse(s.acquired_at) < Date.parse(had.acquired_at)) earliest.set(key, s);
              const text = `${r.title ?? ""}\n${r.snippet ?? ""}`.toLowerCase();
              if (EVENT_PLACES.some((p) => text.includes(p))) namesPlace.set(key, true);
            }
          } catch (e) {
            audit.error = e instanceof Error ? e.message : String(e);
          }
          audit.ms = Date.now() - t0;
          audits.push(audit);
        })(),
      );
    }
  }
  await Promise.all(jobs);
  // A rebuild from the saved raw file reports the time and date of the run that made the searches.
  const seconds = rawSaved ? rawSaved.seconds : Math.round((Date.now() - started) / 100) / 10;

  const failed = audits.filter((a) => a.error);
  const done = audits.length - failed.length;
  const leaks = audits.reduce((n, a) => n + a.leaks, 0);
  const sources = [...earliest.values()].sort((a, b) => Date.parse(a.acquired_at) - Date.parse(b.acquired_at));

  const eventFrom = Date.parse(EVENT_FROM);
  const firstOf = (kind: Source["kind"], needPublished: boolean): Source | null =>
    sources.find(
      (s) =>
        s.kind === kind &&
        Date.parse(s.acquired_at) >= eventFrom &&
        namesPlace.get(canonical(s.url)) === true &&
        (!needPublished || (s.published_at !== null && Date.parse(s.published_at) >= eventFrom)),
    ) ?? null;
  const firstPost = firstOf("social", true);
  const firstNews = firstOf("news", true);
  /** For the record: what the looser rule (collected on or after EVENT_FROM, any publication date) gives. */
  const firstPostAnyDate = firstOf("social", false);
  const firstNewsAnyDate = firstOf("news", false);

  const data: SourcesData = {
    stats: {
      generated_at: rawSaved ? rawSaved.generated_at : new Date().toISOString(),
      keyed: rawSaved ? rawSaved.keyed : keyed(),
      days: days.length,
      queries: queries.length,
      searches: done,
      seconds,
      leaks,
      first_post_at: firstPost?.acquired_at ?? null,
      first_news_at: firstNews?.acquired_at ?? null,
    },
    sources,
  };

  const root = process.cwd();
  const outFile = path.join(root, "public", "data", "sources.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2));

  const auditFile = path.join(root, "data", "keenable-replay.json");
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  audits.sort((a, b) => a.day.localeCompare(b.day) || a.query.localeCompare(b.query));
  fs.writeFileSync(
    auditFile,
    JSON.stringify(
      {
        generated_at: data.stats.generated_at,
        /** true when this file was rebuilt from the saved raw answers; the per-search ms are then not network times */
        rebuilt_from_cache: fromCache,
        event_from: EVENT_FROM,
        event_places: EVENT_PLACES,
        searches_done: done,
        searches_failed: failed.length,
        seconds,
        leaks,
        leak_rows: leakRows,
        results_without_acquired_at: undated,
        first_post: firstPost,
        first_news: firstNews,
        first_post_any_publication_date: firstPostAnyDate,
        first_news_any_publication_date: firstNewsAnyDate,
        searches: audits,
      },
      null,
      2,
    ),
  );

  if (!fromCache) fs.writeFileSync(RAW_FILE, JSON.stringify({ generated_at: data.stats.generated_at, seconds, keyed: data.stats.keyed, searches: rawOut }));

  const kinds: Record<string, number> = {};
  const regions: Record<string, number> = {};
  for (const s of sources) {
    kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
    regions[s.region] = (regions[s.region] ?? 0) + 1;
  }
  const rawResults = audits.reduce((n, a) => n + a.results, 0);
  console.log(`searches done ${done}, failed ${failed.length}, ${seconds} s`);
  console.log(`raw results ${rawResults}, without an acquired time ${undated}, published after query_time ${audits.reduce((n, a) => n + a.published_after_query_time, 0)}`);
  console.log(`LEAKS ${leaks}`);
  console.log(`sources kept ${sources.length}  kinds ${JSON.stringify(kinds)}  regions ${JSON.stringify(regions)}`);
  console.log(`first post: ${firstPost ? `${firstPost.acquired_at}  ${firstPost.url}  "${firstPost.title}"` : "none found"}`);
  console.log(`first news: ${firstNews ? `${firstNews.acquired_at}  ${firstNews.url}  "${firstNews.title}"` : "none found"}`);
  console.log(`without the publication-date condition: first post ${firstPostAnyDate?.acquired_at ?? "none"} ${firstPostAnyDate?.url ?? ""}; first news ${firstNewsAnyDate?.acquired_at ?? "none"} ${firstNewsAnyDate?.url ?? ""} (published ${firstNewsAnyDate?.published_at ?? "unknown"})`);
  for (const f of failed.slice(0, 10)) console.log(`  failed: ${f.day} "${f.query}": ${f.error}`);

  if (leaks > 0) {
    for (const l of leakRows.slice(0, 20)) console.error(`  LEAK: acquired ${l.acquired_at} > query_time ${l.query_time}  ${l.url}`);
    throw new Error(`${leaks} results were acquired after their query_time`);
  }
  if (failed.length > 0) throw new Error(`${failed.length} searches failed; the file holds the ${done} that ran`);
}

main().catch((e) => {
  console.error("build-replay failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
