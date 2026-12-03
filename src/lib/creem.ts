// CREEM checkout + webhook verification (REST, test mode by default).
// Docs: https://docs.creem.io/api-reference/introduction
// Keys come only from environment variables set in hosting secrets:
//   CREEM_API_KEY, CREEM_WEBHOOK_SECRET, CREEM_PRODUCT_STARTER, CREEM_PRODUCT_OPERATOR

import { createHmac, timingSafeEqual } from "crypto";
import { PACKS, type PackId } from "./wallet";

const BASE = process.env.CREEM_MODE === "live" ? "https://api.creem.io" : "https://test-api.creem.io";

export function appUrl(req: Request): string {
  return process.env.APP_URL ?? new URL(req.url).origin;
}

export function productFor(pack: PackId): string | undefined {
  return process.env[PACKS[pack].envProduct];
}

export async function createCheckout(opts: { pack: PackId; walletId: string; successUrl: string }) {
  const apiKey = process.env.CREEM_API_KEY;
  const productId = productFor(opts.pack);
  if (!apiKey || !productId) {
    throw new Error(`CREEM not configured: set CREEM_API_KEY and ${PACKS[opts.pack].envProduct} in your hosting secrets`);
  }
  const res = await fetch(`${BASE}/v1/checkouts`, {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      product_id: productId,
      request_id: `${opts.walletId}_${opts.pack}_${Date.now()}`,
      success_url: opts.successUrl,
      metadata: { wallet_id: opts.walletId, pack: opts.pack },
    }),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`CREEM checkout failed: HTTP ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  return { checkout_url: data.checkout_url as string, checkout_id: data.id as string };
}

/** creem-signature = hex(HMAC-SHA256(rawBody, CREEM_WEBHOOK_SECRET)). */
export function verifySignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.CREEM_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Work out which pack a completed checkout bought: by product id, then by metadata. */
export function packFromEvent(obj: any): PackId | null {
  const productId: string | undefined = obj?.product?.id ?? obj?.order?.product;
  for (const id of Object.keys(PACKS) as PackId[]) if (productId && productFor(id) === productId) return id;
  const meta = obj?.metadata?.pack;
  return meta && meta in PACKS ? (meta as PackId) : null;
}
