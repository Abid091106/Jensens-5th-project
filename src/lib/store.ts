// Tiny key-value store. Uses Upstash Redis (REST) if configured, else process memory.
// Memory is fine for a single-server demo (e.g. `next start` on one Verda VM),
// but serverless hosts can run several instances that don't share memory, so
// set UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN there.

const url = process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN;
const g = globalThis as unknown as { __auroraKv?: Map<string, string> };
const mem: Map<string, string> = (g.__auroraKv ??= new Map());

async function redis(cmd: (string | number)[]): Promise<any> {
  const res = await fetch(url!, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Redis HTTP ${res.status}`);
  return (await res.json()).result;
}

export const storeKind = () => (url && token ? "redis" : "memory");

export async function kvGet(key: string): Promise<string | null> {
  if (url && token) return redis(["GET", key]);
  return mem.get(key) ?? null;
}

export async function kvSet(key: string, value: string): Promise<void> {
  if (url && token) return void (await redis(["SET", key, value]));
  mem.set(key, value);
}

/** Set only if absent. Returns true if it was set (used for webhook idempotency). */
export async function kvSetNx(key: string, value: string): Promise<boolean> {
  if (url && token) return (await redis(["SET", key, value, "NX"])) === "OK";
  if (mem.has(key)) return false;
  mem.set(key, value);
  return true;
}

/** Atomic add; returns the new value. */
export async function kvIncrBy(key: string, by: number): Promise<number> {
  if (url && token) return Number(await redis(["INCRBY", key, by]));
  const v = Number(mem.get(key) ?? 0) + by;
  mem.set(key, String(v));
  return v;
}
