// Prepaid credit wallets, metered server-side (blueprint §5).
// wallet_id is public (safe in CREEM checkout metadata); api_key is the
// customer's secret for calling the integrity API. We store only its hash.

import { createHash, randomBytes } from "crypto";
import { kvGet, kvIncrBy, kvSet } from "./store";

export const PILOT_CREDITS = 50;
export const LOW_BALANCE = 100;
export const COST_LIVE = 1;
export const COST_HISTORICAL = 5;

export const PACKS = {
  starter: { credits: 1000, price_eur: 10, envProduct: "CREEM_PRODUCT_STARTER" },
  operator: { credits: 2000, price_eur: 29, envProduct: "CREEM_PRODUCT_OPERATOR" },
} as const;
export type PackId = keyof typeof PACKS;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createWallet(label?: string) {
  const wallet_id = `w_${randomBytes(8).toString("hex")}`;
  const api_key = `ash_${randomBytes(24).toString("hex")}`;
  await kvSet(`wallet:${wallet_id}:meta`, JSON.stringify({ label: label ?? null, created_at: new Date().toISOString() }));
  await kvSet(`wallet:${wallet_id}:credits`, String(PILOT_CREDITS));
  await kvSet(`apikey:${sha(api_key)}`, wallet_id);
  return { wallet_id, api_key, credits: PILOT_CREDITS };
}

export async function walletForKey(apiKey: string | null): Promise<string | null> {
  if (!apiKey) return null;
  return kvGet(`apikey:${sha(apiKey)}`);
}

export async function walletExists(walletId: string): Promise<boolean> {
  return (await kvGet(`wallet:${walletId}:meta`)) !== null;
}

export async function balance(walletId: string): Promise<number> {
  return Number((await kvGet(`wallet:${walletId}:credits`)) ?? 0);
}

export async function grant(walletId: string, credits: number): Promise<number> {
  return kvIncrBy(`wallet:${walletId}:credits`, credits);
}

/** Deduct `cost` credits. Refunds and returns ok=false if the balance would go negative. */
export async function charge(walletId: string, cost: number): Promise<{ ok: boolean; remaining: number }> {
  const after = await kvIncrBy(`wallet:${walletId}:credits`, -cost);
  if (after < 0) {
    const restored = await kvIncrBy(`wallet:${walletId}:credits`, cost);
    return { ok: false, remaining: restored };
  }
  return { ok: true, remaining: after };
}

export function apiKeyFrom(req: Request): string | null {
  const x = req.headers.get("x-api-key");
  if (x) return x.trim();
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return null;
}
