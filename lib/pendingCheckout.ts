// One unpaid checkout is reused while the fleet is out of credits, so repeated 402 replies
// carry the same pay link. It is cleared as soon as a debit succeeds again.

import { ulid } from "ulid";
import * as creem from "@/lib/creem";

type CheckoutCache = typeof globalThis & {
  __auroraCheckout?: { checkoutId: string; url: string; at: number };
};
const CHECKOUT_REUSE_MS = 10 * 60 * 1000;

export async function pendingCheckout(): Promise<{ checkoutId: string; url: string }> {
  const g = globalThis as CheckoutCache;
  const c = g.__auroraCheckout;
  if (c && Date.now() - c.at < CHECKOUT_REUSE_MS) return { checkoutId: c.checkoutId, url: c.url };
  const made = await creem.createCheckout(`order_${ulid()}`);
  g.__auroraCheckout = { ...made, at: Date.now() };
  return made;
}

export function clearPendingCheckout(): void {
  (globalThis as CheckoutCache).__auroraCheckout = undefined;
}
