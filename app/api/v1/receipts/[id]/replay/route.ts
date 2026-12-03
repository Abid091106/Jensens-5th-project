// POST /api/v1/receipts/{id}/replay
// Paid. Runs the searches again as the web stood at the receipt's moment (Keenable query_time),
// and once more as it stands now, so the two can be compared.

import { ulid } from "ulid";
import { APP } from "@/config/app";
import * as creem from "@/lib/creem";
import { replaySources } from "@/lib/keenable";
import { loadReceipt } from "@/lib/receipts";
import type { AnswerFailed, PaymentRequired, ReceiptReplay } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${APP.DEMO_FLEET_KEY}`) {
    return Response.json({ error: "unauthorized", message: "Send the fleet key as a Bearer token." }, { status: 401 });
  }
  const receipt = await loadReceipt(id);
  if (!receipt) return Response.json({ error: "not_found", message: "No receipt with that id." }, { status: 404 });

  const key = request.headers.get("idempotency-key")?.trim() || `rp_${ulid()}`;
  let d;
  try {
    d = await creem.debit(APP.PRICE_REPLAY, `replay_${id}`, key);
  } catch (e) {
    return Response.json(
      { error: "billing_unavailable", message: e instanceof Error ? e.message : "Creem could not be reached." },
      { status: 502 },
    );
  }
  if (!d.ok) {
    if (d.code === "insufficient_balance") {
      const [bal, checkout] = await Promise.all([creem.balance().catch(() => 0), creem.createCheckout(`order_${ulid()}`)]);
      const body: PaymentRequired = {
        error: "insufficient_credits",
        balance: bal,
        checkout_url: checkout.url,
        checkout_id: checkout.checkoutId,
        message: `A replay costs ${APP.PRICE_REPLAY} credits. Pay at checkout_url, then try again.`,
      };
      return Response.json(body, { status: 402 });
    }
    return Response.json({ error: "billing_conflict", message: d.message, code: d.code }, { status: 409 });
  }

  try {
    const at = new Date(receipt.as_of);
    const { then, now } = await replaySources(receipt.point.lat, receipt.point.lon, at);
    const body: ReceiptReplay = {
      receipt_id: id,
      replayed_at: new Date().toISOString(),
      query_time: at.toISOString(),
      knowable_then: then,
      known_now: now,
      billing: {
        credits_charged: d.replay ? 0 : APP.PRICE_REPLAY,
        balance_after: await creem.balance().catch(() => null),
        creem_transaction_id: d.transactionId,
        idempotent_replay: d.replay,
      },
    };
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    let reversalId: string | null = null;
    try {
      reversalId = (await creem.reverse(d.transactionId)).reversalId;
    } catch {
      reversalId = null;
    }
    const body: AnswerFailed = {
      error: "answer_failed",
      refunded: reversalId !== null,
      reversal_id: reversalId,
      message: e instanceof Error ? e.message : String(e),
    };
    return Response.json(body, { status: 503 });
  }
}
