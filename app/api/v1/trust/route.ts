// GET /api/v1/trust?lat=&lon=&at=
// The paid answer. One Creem debit per answer, labelled with the caller's request id so a
// repeat is never charged twice. If the answer fails, the debit is reversed.

import type { NextRequest } from "next/server";
import { ulid } from "ulid";
import { APP } from "@/config/app";
import { RULE } from "@/config/rule";
import * as creem from "@/lib/creem";
import { computeAnswer } from "@/lib/answer";
import { clearPendingCheckout, pendingCheckout } from "@/lib/pendingCheckout";
import { loadReceipt, receiptIdForRequest, releaseReceiptId, reserveReceiptId, saveReceipt } from "@/lib/receipts";
import type { AnswerFailed, PaymentRequired, Receiver, TrustAnswer } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status: number, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...(extra ?? {}) },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  const t0 = performance.now();
  const q = request.nextUrl.searchParams;

  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${APP.DEMO_FLEET_KEY}`) {
    return json({ error: "unauthorized", message: "Send the fleet key as a Bearer token." }, 401);
  }

  const lat = Number(q.get("lat"));
  const lon = Number(q.get("lon"));
  if (!q.get("lat") || !q.get("lon") || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return json({ error: "bad_request", message: "lat and lon are required numbers." }, 400);
  }
  const receiverParam = q.get("receiver") ?? RULE.DEFAULT_RECEIVER;
  if (receiverParam !== "precise" && receiverParam !== "standard") {
    return json({ error: "bad_request", message: 'receiver must be "precise" or "standard".' }, 400);
  }
  const receiver: Receiver = receiverParam;
  const atParam = q.get("at");
  let at = new Date();
  let live = true;
  if (atParam) {
    const parsed = new Date(atParam);
    if (Number.isNaN(parsed.getTime())) {
      return json({ error: "bad_request", message: "at must be an ISO time." }, 400);
    }
    if (parsed.getTime() > Date.now()) {
      return json({ error: "bad_request", message: "at cannot be in the future." }, 400);
    }
    at = parsed;
    live = false;
  }

  const requestId = request.headers.get("idempotency-key")?.trim() || `req_${ulid()}`;
  if (!/^[A-Za-z0-9_.:-]{4,120}$/.test(requestId)) {
    return json({ error: "bad_request", message: "Idempotency-Key has unsupported characters." }, 400);
  }

  // A repeat of a request we have seen: same Creem reference and key, so Creem replays the debit.
  const seenReceiptId = await receiptIdForRequest(requestId);
  if (seenReceiptId) {
    const stored = await loadReceipt(seenReceiptId);
    if (!stored) {
      return json(
        {
          error: "request_already_failed",
          message: "This request id was used for an answer that failed and was refunded. Send a new Idempotency-Key.",
        },
        409,
      );
    }
    const d = await creem.debit(APP.PRICE_ANSWER, seenReceiptId, requestId);
    if (!d.ok) {
      return json({ error: "billing_conflict", message: d.message, code: d.code }, d.status === 422 ? 402 : 409);
    }
    const bal = await creem.balance().catch(() => null);
    const repeat: TrustAnswer = {
      ...stored,
      billing: {
        credits_charged: d.replay ? 0 : APP.PRICE_ANSWER,
        balance_after: bal,
        creem_transaction_id: d.transactionId,
        idempotent_replay: d.replay,
      },
      timing_ms: { total: Math.round(performance.now() - t0) },
    };
    return json(repeat, 200, { "x-idempotent-replay": String(d.replay) });
  }

  const receiptId = `rcp_${ulid()}`;
  await reserveReceiptId(requestId, receiptId);

  // Charge and compute at the same time. If the charge is refused the computed answer is discarded.
  // If the computation fails the charge is reversed.
  const tDebit = performance.now();
  const debitP = creem.debit(APP.PRICE_ANSWER, receiptId, requestId);
  const computeP = computeAnswer(lat, lon, at, live, receiver).then(
    (c) => ({ ok: true as const, c }),
    (e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }),
  );

  let d;
  try {
    d = await debitP;
  } catch (e) {
    await releaseReceiptId(requestId);
    return json(
      { error: "billing_unavailable", message: e instanceof Error ? e.message : "Creem could not be reached." },
      502,
    );
  }
  const debitMs = Math.round(performance.now() - tDebit);

  if (!d.ok) {
    // Nothing was charged, so the same request id may be sent again after payment.
    await releaseReceiptId(requestId);
    if (d.code === "insufficient_balance") {
      const [bal, checkout] = await Promise.all([creem.balance().catch(() => 0), pendingCheckout()]);
      const body: PaymentRequired = {
        error: "insufficient_credits",
        balance: bal,
        checkout_url: checkout.url,
        checkout_id: checkout.checkoutId,
        message: "Out of credits. Pay at checkout_url, then send the request again.",
      };
      return json(body, 402);
    }
    return json({ error: "billing_conflict", message: d.message, code: d.code }, 409);
  }

  clearPendingCheckout();
  const balanceP = creem.balance().catch(() => null);
  const computed = await computeP;

  if (!computed.ok) {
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
      message: computed.message,
    };
    return json(body, 503);
  }

  const { c } = computed;
  const answer: TrustAnswer = {
    receipt_id: receiptId,
    request_id: requestId,
    asked_at: new Date().toISOString(),
    as_of: at.toISOString(),
    mode: live ? "live" : "replay",
    point: { lat, lon },
    trust_gps: c.result.trust_gps,
    verdict: c.result.verdict,
    receiver,
    summary: c.result.summary,
    evidence: { aircraft: c.aircraft, notices: c.notices, sun: c.sun, sources: c.sources },
    coverage: c.result.coverage,
    rule: c.result.rule,
    billing: {
      credits_charged: d.replay ? 0 : APP.PRICE_ANSWER,
      balance_after: await balanceP,
      creem_transaction_id: d.transactionId,
      idempotent_replay: d.replay,
    },
    timing_ms: { ...c.timing_ms, creem_debit: debitMs, total: Math.round(performance.now() - t0) },
  };
  await saveReceipt(answer);
  return json(answer, 200, { "x-idempotent-replay": String(d.replay) });
}
