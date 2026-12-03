// Keenable client: web search (live), Time Machine (as_of replay), fetch.
// Docs: https://docs.keenable.ai/api-reference
// The key is read only from the KEENABLE_API_KEY environment variable,
// which you set in your hosting provider's secrets settings.

const API = "https://api.keenable.ai";
const TITLE = "AuroraShield";

export interface KeenableResult {
  title: string;
  url: string;
  snippet: string;
  published_at?: string;
  acquired_at?: string;
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", "X-Keenable-Title": TITLE };
  const key = process.env.KEENABLE_API_KEY;
  if (key) h["X-API-Key"] = key;
  return h;
}

export const hasKeenableKey = () => Boolean(process.env.KEENABLE_API_KEY);

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Keenable ${path} -> HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

/** Live web search. Uses the keyed endpoint when a key is set, else the keyless public one. */
export async function search(query: string, maxResults = 10): Promise<KeenableResult[]> {
  const path = hasKeenableKey() ? "/v1/search" : "/v1/search/public";
  const data = await post(path, { query, max_results: maxResults });
  return (data.results ?? []) as KeenableResult[];
}

/** Time Machine search: the web as Keenable captured it at `asOf` (RFC 3339 with offset). Early access + key required. */
export async function timeMachineSearch(query: string, asOf: string, maxResults = 10): Promise<KeenableResult[]> {
  if (!hasKeenableKey()) throw new Error("Time Machine needs KEENABLE_API_KEY (and early access enabled for your org)");
  const data = await post("/v1/time-machine/search", { query, as_of: asOf, max_results: maxResults });
  return (data.results ?? []) as KeenableResult[];
}

/**
 * Structured extraction from pages via /v1/fetch with a JSON schema.
 * Optional (ENABLE_KEENABLE_EXTRACTION=1): costs one fetch per URL.
 */
export async function fetchStructured(urls: string[], prompt: string, schema: object): Promise<any[]> {
  if (!hasKeenableKey() || urls.length === 0) return [];
  const data = await post("/v1/fetch", { urls: urls.slice(0, 20), content: { prompt, schema, max_chars: 8000 } });
  return data.results ?? [];
}
