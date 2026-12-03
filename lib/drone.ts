"use client";

// Client actions for the scripted drone. The drone is a script, not a language model:
// it sends real HTTP requests to our paid endpoint and prints what comes back.

import { APP, MISSION, MISSION_VIEW } from "@/config/app";
import { useStore, type PointSel } from "./store";
import type { AnswerFailed, PaymentRequired, ReceiptReplay, TrustAnswer, WalletView } from "./types";

const AUTH = { Authorization: `Bearer ${APP.DEMO_FLEET_KEY}` };
const PAY_POLL_MS = 2000;
const PAY_POLL_MAX_MS = 20 * 60 * 1000;

let last: { point: PointSel; atIso: string | null; key: string } | null = null;
let missionRunning = false;
let payWait: Promise<boolean> | null = null;

const st = () => useStore.getState();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function newKey(): string {
  return `req_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function shortTime(iso: string): string {
  const d = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(
    d.getUTCMinutes(),
  ).padStart(2, "0")} UTC`;
}

export async function refreshWallet(): Promise<void> {
  try {
    const res = await fetch("/api/wallet", { cache: "no-store" });
    if (res.ok) st().setWallet((await res.json()) as WalletView);
  } catch {
    // the wallet card keeps its last value; the next action refreshes it
  }
}

export async function loadReceipts(): Promise<void> {
  try {
    const res = await fetch("/api/v1/receipts", { cache: "no-store" });
    if (!res.ok) return;
    const j = (await res.json()) as { receipts: TrustAnswer[] };
    for (const r of [...j.receipts].reverse()) st().addReceipt(r);
  } catch {
    // receipts list stays as it is
  }
}

/** Wait until Creem reports the checkout as paid. Resolves true when paid. */
function waitForPayment(checkoutId: string): Promise<boolean> {
  if (payWait) return payWait;
  payWait = (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < PAY_POLL_MAX_MS) {
      await sleep(PAY_POLL_MS);
      if (!st().payment) return true; // cleared elsewhere (for example the return page)
      try {
        const res = await fetch(`/api/checkout/status?checkout_id=${encodeURIComponent(checkoutId)}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const j = (await res.json()) as { status?: string; granted_by?: string | null; balance?: number };
          if (j.granted_by || j.status === "completed") {
            st().addLine({
              kind: "note",
              text: "Payment confirmed by Creem.",
              detail:
                typeof j.balance === "number"
                  ? `Balance ${j.balance} credits.${j.granted_by ? ` Credits added by ${j.granted_by === "creem" ? "Creem" : "our server"}.` : ""}`
                  : undefined,
            });
            st().setPayment(null);
            await refreshWallet();
            return true;
          }
        }
      } catch {
        // keep waiting; a dropped poll is not a failed payment
      }
    }
    return false;
  })().finally(() => {
    payWait = null;
  });
  return payWait;
}

export async function ask(
  point: PointSel,
  atIso: string | null,
  opts?: { idempotencyKey?: string },
): Promise<void> {
  const s = st();
  const at = atIso ?? (s.mode === "replay" ? new Date(s.timeMs).toISOString() : null);
  const key = opts?.idempotencyKey ?? newKey();
  last = { point, atIso: at, key };
  s.setPoint(point);
  s.setPending(true);

  const qs = new URLSearchParams({ lat: point.lat.toFixed(4), lon: point.lon.toFixed(4) });
  if (at) qs.set("at", at);
  qs.set("receiver", s.receiver);
  const path = `/api/v1/trust?${qs.toString()}`;
  s.addLine({ kind: "request", text: `GET ${decodeURIComponent(path)}`, detail: `Idempotency-Key: ${key}` });

  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(path, { headers: { ...AUTH, "Idempotency-Key": key }, cache: "no-store" });
  } catch (e) {
    s.addLine({ kind: "error", text: "Request failed to send.", detail: e instanceof Error ? e.message : String(e) });
    s.setPending(false);
    return;
  }
  const ms = Math.round(performance.now() - t0);
  const body: unknown = await res.json().catch(() => null);

  if (res.status === 200 && body) {
    const a = body as TrustAnswer;
    s.setAnswer(a);
    s.addReceipt(a);
    s.setPayment(null);
    const bal = a.billing.balance_after === null ? "unknown" : String(a.billing.balance_after);
    s.addLine({
      kind: "response",
      status: 200,
      text: `200 ${a.verdict}`,
      detail: a.billing.idempotent_replay
        ? `Repeat of an earlier request. Creem did not charge again. Balance ${bal}. ${ms} ms.`
        : `Charged ${a.billing.credits_charged} credit. Balance ${bal}. Receipt ${a.receipt_id}. ${ms} ms.`,
    });
    s.setPending(false);
    void refreshWallet();
    return;
  }

  if (res.status === 402 && body) {
    const p = body as PaymentRequired;
    s.setPayment(p);
    s.setPending(false);
    s.addLine({
      kind: "pay",
      status: 402,
      text: "402 Payment required",
      detail: `Balance ${p.balance}. The drone cannot pay. It passes the pay link to its operator and waits.`,
    });
    void refreshWallet();
    const paid = await waitForPayment(p.checkout_id);
    if (paid) {
      s.addLine({ kind: "note", text: "Sending the same request again.", detail: `Idempotency-Key: ${key}` });
      await ask(point, at, { idempotencyKey: key });
    }
    return;
  }

  if (res.status === 503 && body) {
    const f = body as AnswerFailed;
    s.addLine({
      kind: "error",
      status: 503,
      text: "503 Answer failed",
      detail: f.refunded
        ? `${f.message} The credit was returned by Creem (reversal ${f.reversal_id}).`
        : `${f.message} The refund could not be confirmed.`,
    });
    s.setPending(false);
    void refreshWallet();
    return;
  }

  const msg = body && typeof body === "object" && "message" in body ? String((body as { message: unknown }).message) : "";
  s.addLine({ kind: "error", status: res.status, text: `${res.status} Request refused`, detail: msg });
  s.setPending(false);
}

/** Send the last request again with the same Idempotency-Key. Creem must not charge twice. */
export async function repeatLast(): Promise<void> {
  if (!last) {
    st().addLine({ kind: "note", text: "No earlier request to repeat." });
    return;
  }
  st().addLine({ kind: "note", text: "Repeating the last request with the same key." });
  await ask(last.point, last.atIso, { idempotencyKey: last.key });
}

/** Set while the mission pauses on an answer: calling it ends the pause at once. */
let endDwell: (() => void) | null = null;

/** The pause on each answer. It ends after `ms`, or sooner when Run mission is pressed again. */
function dwell(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      endDwell = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    endDwell = done;
  });
}

export async function runMission(): Promise<void> {
  if (missionRunning) {
    // A second press while the mission runs moves on to the next stop.
    endDwell?.();
    return;
  }
  missionRunning = true;
  const s = st();
  s.setPlaying(false);
  s.setMode("replay");
  try {
    // An empty wallet starts on the free trial, as a new customer's would. Granted once per fleet.
    if ((st().wallet?.balance ?? 0) === 0) await grantTrial();
    for (const w of MISSION) {
      st().setTime(Date.parse(w.at));
      st().setFocus({ lat: w.lat, lon: w.lon, zoom: MISSION_VIEW.ZOOM });
      st().addLine({ kind: "note", text: `Waypoint: ${w.label}`, detail: shortTime(w.at) });
      await sleep(MISSION_VIEW.GLIDE_MS);
      await ask({ lat: w.lat, lon: w.lon, label: w.label }, w.at);
      await dwell(MISSION_VIEW.DWELL_MS);
    }
    st().addLine({ kind: "note", text: "Mission complete." });
  } finally {
    missionRunning = false;
  }
}

export async function grantTrial(): Promise<void> {
  try {
    const res = await fetch("/api/wallet/trial", { method: "POST" });
    if (res.ok) {
      const w = (await res.json()) as WalletView;
      st().setWallet(w);
      st().addLine({ kind: "note", text: `Trial credits requested. Balance ${w.balance}.`, detail: "A trial can be granted once per fleet." });
    } else {
      st().addLine({ kind: "error", status: res.status, text: "Trial credits were refused." });
    }
  } catch (e) {
    st().addLine({ kind: "error", text: "Trial request failed to send.", detail: e instanceof Error ? e.message : String(e) });
  }
}

export async function buyCredits(): Promise<void> {
  try {
    const res = await fetch("/api/checkout", { method: "POST" });
    if (!res.ok) {
      st().addLine({ kind: "error", status: res.status, text: "Creem did not create a checkout." });
      return;
    }
    const j = (await res.json()) as { checkout_id: string; url: string };
    st().setPayment({
      error: "insufficient_credits",
      balance: st().wallet?.balance ?? 0,
      checkout_url: j.url,
      checkout_id: j.checkout_id,
      message: "Checkout created.",
    });
    st().addLine({ kind: "pay", text: "Creem checkout created (test mode).", detail: j.checkout_id });
    void waitForPayment(j.checkout_id);
  } catch (e) {
    st().addLine({ kind: "error", text: "Checkout request failed to send.", detail: e instanceof Error ? e.message : String(e) });
  }
}

export async function fireRace(): Promise<void> {
  st().addLine({ kind: "request", text: "POST /api/wallet/race", detail: "Six debits of 3 credits sent at the same moment to a separate account holding 10." });
  try {
    const res = await fetch("/api/wallet/race", { method: "POST" });
    const j = (await res.json()) as {
      balance_before: number;
      balance_after: number;
      results: { i: number; ok: boolean; status: number; code?: string }[];
    };
    const okN = j.results.filter((r) => r.ok).length;
    const refused = j.results.length - okN;
    st().addLine({
      kind: "response",
      status: res.status,
      text: `${okN} accepted, ${refused} refused`,
      detail: `${j.results.map((r) => `#${r.i} ${r.status}${r.ok ? "" : ` ${r.code ?? ""}`}`).join("  ")}. Balance ${j.balance_before} to ${j.balance_after}.`,
    });
  } catch (e) {
    st().addLine({ kind: "error", text: "The race test failed to run.", detail: e instanceof Error ? e.message : String(e) });
  }
}

export async function failNext(): Promise<void> {
  try {
    const res = await fetch("/api/demo/fail-next", { method: "POST" });
    if (res.ok) {
      st().addLine({ kind: "note", text: "Demo switch on: one data source is off for the next answer.", detail: "The next answer will fail and Creem will return the credit." });
    }
  } catch (e) {
    st().addLine({ kind: "error", text: "The demo switch could not be set.", detail: e instanceof Error ? e.message : String(e) });
  }
}

export async function replayReceipt(id: string): Promise<void> {
  const path = `/api/v1/receipts/${id}/replay`;
  st().addLine({ kind: "request", text: `POST ${path}`, detail: "Search the web again as it stood at this receipt's moment." });
  const t0 = performance.now();
  try {
    const res = await fetch(path, { method: "POST", headers: { ...AUTH, "Idempotency-Key": newKey() } });
    const ms = Math.round(performance.now() - t0);
    const body: unknown = await res.json().catch(() => null);
    if (res.status === 200 && body) {
      const r = body as ReceiptReplay;
      st().setReplay(r);
      st().addLine({
        kind: "response",
        status: 200,
        text: `200 Replay of ${id}`,
        detail: `Knowable then: ${r.knowable_then.length} sources. Known now: ${r.known_now.length}. Charged ${r.billing.credits_charged} credits. ${ms} ms.`,
      });
      void refreshWallet();
    } else if (res.status === 402 && body) {
      const p = body as PaymentRequired;
      st().setPayment(p);
      st().addLine({ kind: "pay", status: 402, text: "402 Payment required", detail: p.message });
      void waitForPayment(p.checkout_id);
    } else if (res.status === 503 && body) {
      const f = body as AnswerFailed;
      st().addLine({
        kind: "error",
        status: 503,
        text: "503 Replay failed",
        detail: f.refunded ? `Credits returned by Creem (reversal ${f.reversal_id}).` : "The refund could not be confirmed.",
      });
      void refreshWallet();
    } else {
      st().addLine({ kind: "error", status: res.status, text: `${res.status} Replay refused` });
    }
  } catch (e) {
    st().addLine({ kind: "error", text: "Replay request failed to send.", detail: e instanceof Error ? e.message : String(e) });
  }
}

/** Ask about the point selected on the map, at the timeline's time (or now, in live mode). */
export async function askHere(): Promise<void> {
  const p = st().point;
  if (!p) {
    st().addLine({ kind: "note", text: "Click the map to choose a point first." });
    return;
  }
  await ask(p, null);
}
