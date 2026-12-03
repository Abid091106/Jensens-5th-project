// GET /api/monitors: the "Watching" feed.
// Without KEENABLE_API_KEY: { enabled: false, monitors: [], results: [] }.
// With a key: one Keenable search monitor per region in REGIONS, created at most once
// (ids kept in data/monitors.json), and the latest results of each.
// Shapes follow https://docs.keenable.ai/api-reference/openapi.json:
//   POST /v1/monitors            { name, type: "search", search: { query, max_results }, schedule: { type: "interval", value } }
//   GET  /v1/monitors?limit=     { data: Monitor[], has_more, next_cursor }
//   GET  /v1/monitors/{id}/results?limit=   { data: Result[], has_more, next_cursor }

import fs from "fs";
import path from "path";
import { connection } from "next/server";
import { APP, REGIONS } from "@/config/app";
import { domainOf, KeenableError, keyed, kGet, kPost } from "@/lib/keenable";
import { probeTimeMachineOnce } from "@/lib/notices";

// ---------- settings for this file (the team's to set; move to config/app.ts if wanted) ----------

/** Keenable's shortest interval is 10 minutes. */
const MONITOR_INTERVAL = "10m";
const MONITOR_MAX_RESULTS = 10;
/** Results shown per monitor. */
const RESULTS_PER_MONITOR = 5;
/** The feed is read from Keenable at most this often. */
const FEED_CACHE_MS = 60_000;
const LIST_LIMIT = 100;
/** Monitors made by this app carry this prefix, so they can be found again if data/monitors.json is lost. */
const NAME_PREFIX = `${APP.KEENABLE_TITLE}: `;

interface SavedMonitor {
  region: string;
  id: string;
  name: string;
  query: string;
  created_at: string;
}
interface SavedFile {
  updated_at: string;
  monitors: SavedMonitor[];
}

interface KMonitor {
  id: string;
  name: string | null;
  type: string;
  status: string;
  search: { query: string; max_results: number } | null;
  schedule: { type: string; value?: string | null; timezone?: string | null } | null;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
}
interface KList<T> {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}
interface KMonitorResult {
  id: string;
  url: string;
  title?: string | null;
  published_at?: string | null;
  acquired_at?: string | null;
  matched_at?: string | null;
  summary?: string | null;
  importance?: number | null;
  kind?: string | null;
  source_type?: string | null;
  same_story?: number;
}

interface MonitorView {
  id: string;
  region: string;
  region_name: string;
  name: string;
  query: string;
  status: string;
  interval: string | null;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
}
interface ResultView {
  monitor_id: string;
  region: string;
  url: string;
  title: string;
  domain: string;
  published_at: string | null;
  acquired_at: string | null;
  matched_at: string | null;
  summary: string | null;
  importance: number | null;
  kind: string | null;
}
interface Feed {
  enabled: boolean;
  monitors: MonitorView[];
  results: ResultView[];
  fetched_at?: string;
  errors?: string[];
}

function savedFile(): string {
  return path.join(process.cwd(), "data", "monitors.json");
}

function readSaved(): SavedFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(savedFile(), "utf8")) as Partial<SavedFile>;
    return { updated_at: parsed.updated_at ?? "", monitors: Array.isArray(parsed.monitors) ? parsed.monitors : [] };
  } catch {
    return { updated_at: "", monitors: [] };
  }
}

function writeSaved(monitors: SavedMonitor[]): void {
  const file = savedFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body: SavedFile = { updated_at: new Date().toISOString(), monitors };
  fs.writeFileSync(file, JSON.stringify(body, null, 2));
}

function queryFor(regionName: string): string {
  return `New reports or official notices of GPS or GNSS interference, jamming or spoofing affecting aircraft or ships near ${regionName}`;
}

function why(e: unknown): string {
  if (e instanceof KeenableError) return `${e.code} (${e.status}): ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

/** Every monitor the organization has, up to LIST_LIMIT. */
async function listRemote(): Promise<KMonitor[]> {
  const page = await kGet<KList<KMonitor>>(`/v1/monitors?limit=${LIST_LIMIT}`);
  return Array.isArray(page?.data) ? page.data : [];
}

/**
 * Make sure each region has one monitor. A region already in data/monitors.json is left alone.
 * A region missing from the file is first looked for among the remote monitors by name,
 * and only created when it is not there either.
 */
async function ensureMonitors(remote: KMonitor[], errors: string[]): Promise<SavedMonitor[]> {
  const saved = readSaved().monitors;
  let changed = false;
  for (const region of REGIONS) {
    if (saved.some((m) => m.region === region.key)) continue;
    const name = NAME_PREFIX + region.key;
    const query = queryFor(region.name);
    const existing = remote.find((m) => m.name === name && m.status !== "disabled" && m.status !== "completed");
    if (existing) {
      saved.push({ region: region.key, id: existing.id, name, query: existing.search?.query ?? query, created_at: existing.created_at });
      changed = true;
      continue;
    }
    try {
      const made = await kPost<KMonitor>(
        "/v1/monitors",
        null,
        {
          name,
          type: "search",
          search: { query, max_results: MONITOR_MAX_RESULTS },
          schedule: { type: "interval", value: MONITOR_INTERVAL },
        },
        { retries: 1, headers: { "Idempotency-Key": `${APP.KEENABLE_TITLE}-monitor-${region.key}` } },
      );
      if (!made?.id) throw new Error("Keenable returned no monitor id");
      saved.push({ region: region.key, id: made.id, name, query, created_at: made.created_at ?? new Date().toISOString() });
      remote.push(made);
      changed = true;
    } catch (e) {
      errors.push(`Monitor for ${region.name} was not created: ${why(e)}`);
      // A refusal that applies to every region (bad key, limit reached) will repeat; stop here.
      if (e instanceof KeenableError && [401, 402, 403].includes(e.status)) break;
    }
  }
  if (changed) writeSaved(saved);
  return saved;
}

async function buildFeed(): Promise<Feed> {
  const errors: string[] = [];
  let remote: KMonitor[] = [];
  try {
    remote = await listRemote();
  } catch (e) {
    errors.push(`Monitors could not be listed: ${why(e)}`);
    // Without the list we cannot tell what exists, so nothing is created on this pass.
    const known = readSaved().monitors;
    return {
      enabled: true,
      monitors: known.map((m) => toView(m, undefined)),
      results: [],
      fetched_at: new Date().toISOString(),
      errors,
    };
  }

  const saved = await ensureMonitors(remote, errors);
  const byId = new Map(remote.map((m) => [m.id, m]));
  const monitors = saved.map((m) => toView(m, byId.get(m.id)));

  const lists = await Promise.all(
    saved.map(async (m) => {
      try {
        const page = await kGet<KList<KMonitorResult>>(`/v1/monitors/${encodeURIComponent(m.id)}/results?limit=${RESULTS_PER_MONITOR}`);
        const rows = Array.isArray(page?.data) ? page.data : [];
        return rows.map(
          (r): ResultView => ({
            monitor_id: m.id,
            region: m.region,
            url: r.url,
            title: r.title ?? domainOf(r.url),
            domain: domainOf(r.url),
            published_at: r.published_at ?? null,
            acquired_at: r.acquired_at ?? null,
            matched_at: r.matched_at ?? null,
            summary: r.summary ?? null,
            importance: r.importance ?? null,
            kind: r.kind ?? null,
          }),
        );
      } catch (e) {
        errors.push(`Results for ${m.region} could not be read: ${why(e)}`);
        return [] as ResultView[];
      }
    }),
  );
  const results = lists
    .flat()
    .sort((a, b) => Date.parse(b.matched_at ?? b.acquired_at ?? "") - Date.parse(a.matched_at ?? a.acquired_at ?? "") || 0);

  const feed: Feed = { enabled: true, monitors, results, fetched_at: new Date().toISOString() };
  if (errors.length) feed.errors = errors;
  return feed;
}

function toView(m: SavedMonitor, live: KMonitor | undefined): MonitorView {
  const region = REGIONS.find((r) => r.key === m.region);
  return {
    id: m.id,
    region: m.region,
    region_name: region?.name ?? m.region,
    name: m.name,
    query: live?.search?.query ?? m.query,
    status: live?.status ?? "unknown",
    interval: live?.schedule?.value ?? null,
    last_run_at: live?.last_run_at ?? null,
    next_run_at: live?.next_run_at ?? null,
    created_at: m.created_at,
  };
}

let cached: { at: number; feed: Feed } | null = null;
let building: Promise<Feed> | null = null;

/** One build at a time, so two requests arriving together cannot create the same monitor twice. Never rejects. */
function rebuild(): Promise<Feed> {
  if (!building) {
    building = buildFeed()
      .catch((e): Feed => ({
        enabled: true,
        monitors: cached?.feed.monitors ?? [],
        results: cached?.feed.results ?? [],
        fetched_at: new Date().toISOString(),
        errors: [`The feed could not be built: ${why(e)}`],
      }))
      .then((feed) => {
        cached = { at: Date.now(), feed };
        return feed;
      })
      .finally(() => {
        building = null;
      });
  }
  return building;
}

export async function GET(): Promise<Response> {
  // Answer per request: the key may be added to .env.local after the app is built.
  await connection();

  try {
    if (!keyed()) {
      return Response.json({ enabled: false, monitors: [], results: [] } satisfies Feed);
    }

    // One time-machine probe, in the background; its outcome goes to data/keenable-timemachine.json.
    void probeTimeMachineOnce();

    // The UI polls this route. Once a feed exists it is returned at once; when it is older than
    // FEED_CACHE_MS a new one is built in the background for the next poll.
    if (cached) {
      if (Date.now() - cached.at >= FEED_CACHE_MS) void rebuild();
      return Response.json(cached.feed);
    }
    return Response.json(await rebuild());
  } catch (e) {
    const feed: Feed = { enabled: true, monitors: [], results: [], errors: [`The feed could not be read: ${why(e)}`] };
    return Response.json(feed);
  }
}
