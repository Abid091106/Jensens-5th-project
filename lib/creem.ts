// Creem client for the demo fleet. Server only.
// The key is read from process.env.CREEM_TEST_KEY at call time and is never logged or returned.
// Ids (not secrets) live in data/creem.json, written by scripts/creem-setup.ts.

import crypto from "node:crypto";
import { demoRunStartedAt } from "./demoEpoch";
import fs from "node:fs";
import path from "node:path";
import { APP } from "../config/app";
import type { DebitResult, LedgerEntry, WalletView } from "./types";

/** Technical settings for the Creem calls. Prices and credit amounts are in config/app.ts. */
export const CREEM = {
  BASE_URL: "https://test-api.creem.io",
  /** every call is abandoned after this long */
  TIMEOUT_MS: 10_000,
  PACK_EXTERNAL_ID: "aurorashield_pack_v1",
  ACCOUNT_NAME: "Answers",
  UNIT_LABEL: "credits",
  RACE_CUSTOMER: "fleet_demo_race",
  RACE_ACCOUNT_NAME: "Race demo",
  /** the parallel-debit demonstration: RACE_DEBITS debits of RACE_DEBIT_AMOUNT on a balance of RACE_BALANCE */
  RACE_BALANCE: 10,
  RACE_DEBITS: 6,
  RACE_DEBIT_AMOUNT: 3,
  LICENSE_EXPIRY: { interval: "year", interval_count: 1 },
  SUCCESS_URL: "http://localhost:3000/api/checkout/return",
  /** Creem refuses an entries page larger than 100 */
  ENTRIES_PAGE: 100,
  ENTRIES_MAX_PAGES: 50,
  WALLET_ENTRIES: 10,
  /** after a checkout completes, wait this long for Creem's own credit grant before the server grants */
  GRANT_WAIT_MS: 8_000,
  GRANT_POLL_MS: 1_500,
  /** the return page waits this long for a checkout that Creem still reports as pending or processing */
  RETURN_WAIT_MS: 8_000,
  /** after a server grant, keep looking for a late Creem grant for this long, and undo ours if one appears */
  GRANT_RECHECK_MS: 15 * 60_000,
  /** allowance for clock difference between this machine and Creem */
  CLOCK_SLACK_MS: 120_000,
  /** unpaid checkout records kept in data/creem.json */
  MAX_OPEN_CHECKOUTS: 50,
} as const;

/**
 * Idempotency keys this app writes itself. The server's own pack grants (key checkout_<id>) are
 * recognised by their recorded transaction ids instead, so a Creem key of a similar form is not mistaken for ours.
 */
const OWN_KEY_PREFIXES = ["trial_", "race_", "selftest_", "libtest_", "rev_"];

const DATA_DIR = path.join(process.cwd(), "data");
const STATE_FILE = path.join(DATA_DIR, "creem.json");
const LAST_CHECKOUT_FILE = path.join(DATA_DIR, "creem-last-checkout.json");

// ---------- state file ----------

export interface CheckoutRecord {
  request_id: string;
  created_at: string;
  status: string;
  granted_by: "creem" | "server" | null;
  settled_at?: string;
  order_id?: string | null;
  /** the account that received the pack's credits */
  account_id?: string;
  creem_transaction_id?: string;
  server_transaction_id?: string;
  /** true when the server granted first, Creem granted later, and the server grant was reversed */
  server_grant_reversed?: boolean;
}

export interface CreemState {
  mode: "test";
  customer_id: string;
  /** the "Answers" account made by creem-setup */
  account_id: string;
  /** the account the app reads and debits; differs from account_id only if Creem put purchased credits elsewhere */
  active_account_id: string;
  race_account_id: string;
  product_id: string;
  product_external_id: string;
  /** full license key from a paid checkout. This file is gitignored and never served. */
  license_key?: string;
  license_id?: string;
  checkouts: Record<string, CheckoutRecord>;
  updated_at: string;
}

export function stateExists(): boolean {
  return fs.existsSync(STATE_FILE);
}

export function readState(): CreemState {
  if (!fs.existsSync(STATE_FILE)) {
    throw new Error("data/creem.json is missing. Run scripts/creem-setup.ts first.");
  }
  const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as CreemState;
  if (!s.checkouts) s.checkouts = {};
  if (!s.active_account_id) s.active_account_id = s.account_id;
  return s;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function writeState(state: CreemState): void {
  state.updated_at = new Date().toISOString();
  writeJson(STATE_FILE, state);
}

/** Read, change and write in one synchronous step, so two requests cannot interleave. */
function updateState(change: (s: CreemState) => void): CreemState {
  const s = readState();
  change(s);
  writeState(s);
  return s;
}

// ---------- http ----------

export class CreemError extends Error {
  status: number;
  code: string;
  body: unknown;
  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = "CreemError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** Creem could not be reached, or did not answer within TIMEOUT_MS. */
export class CreemNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreemNetworkError";
  }
}

export interface CreemReply {
  status: number;
  ok: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  /** header x-idempotent-replay: true */
  replay: boolean;
  ms: number;
}

export async function creemCall(method: "GET" | "POST", pathAndQuery: string, body?: unknown): Promise<CreemReply> {
  const key = process.env.CREEM_TEST_KEY;
  if (!key) throw new Error("CREEM_TEST_KEY is not set in the server environment.");
  const started = Date.now();
  let res: Response;
  let text: string;
  try {
    res = await fetch(CREEM.BASE_URL + pathAndQuery, {
      method,
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(CREEM.TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    const name = e instanceof Error ? e.name : "Error";
    const what = name === "TimeoutError" || name === "AbortError" ? `no answer within ${CREEM.TIMEOUT_MS / 1000} s` : "network failure";
    throw new CreemNetworkError(`Creem ${method} ${pathAndQuery.split("?")[0]}: ${what}`);
  }
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return {
    status: res.status,
    ok: res.ok,
    body: parsed,
    replay: res.headers.get("x-idempotent-replay") === "true",
    ms: Date.now() - started,
  };
}

/**
 * Creem has two error bodies.
 * Credits endpoints: {"error":{"type","code","message","param","request_id"}}.
 * Products, customers, checkouts, licenses: {"trace_id","status","error","message":[...],"timestamp"}.
 */
export function describeCreemError(body: unknown, status: number): { code: string; message: string } {
  const fallback = `Creem returned ${status}`;
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const e = b.error;
    if (e && typeof e === "object") {
      const o = e as Record<string, unknown>;
      const code = typeof o.code === "string" ? o.code : typeof o.type === "string" ? o.type : `http_${status}`;
      return { code, message: typeof o.message === "string" ? o.message : fallback };
    }
    const m = b.message;
    const message = Array.isArray(m) ? m.join("; ") : typeof m === "string" ? m : typeof e === "string" ? e : fallback;
    return { code: typeof b.code === "string" ? b.code : `http_${status}`, message };
  }
  return { code: `http_${status}`, message: typeof body === "string" && body ? body.slice(0, 200) : fallback };
}

function toError(r: CreemReply): CreemError {
  const d = describeCreemError(r.body, r.status);
  return new CreemError(r.status, d.code, d.message, r.body);
}

/** For route handlers: a status and a JSON body for any thrown error. Never includes the key. */
export function errorResponse(e: unknown): { status: number; body: { error: string; message: string } } {
  if (e instanceof CreemError) return { status: e.status >= 400 && e.status < 500 ? e.status : 502, body: { error: e.code, message: e.message } };
  if (e instanceof CreemNetworkError) return { status: 504, body: { error: "creem_unreachable", message: e.message } };
  return { status: 500, body: { error: "server_error", message: e instanceof Error ? e.message : "Unknown error" } };
}

// ---------- amounts ----------

/** Creem takes amounts as JSON strings of whole numbers. Zero is accepted by Creem, so it is refused here. */
function amountString(amount: number): string | null {
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  return String(amount);
}

function accountPath(accountId: string): string {
  return `/v1/customer-credits/accounts/${encodeURIComponent(accountId)}`;
}

export function fleetAccountId(): string {
  return readState().active_account_id;
}

export function raceAccountId(): string {
  return readState().race_account_id;
}

// ---------- transactions cache ----------

interface TxInfo {
  id: string;
  reference?: string;
  idempotency_key?: string;
  reversal_of: string | null;
  created_at?: string;
}

/** Transactions never change once written, so they are kept for the life of the process. */
const txCache = new Map<string, TxInfo>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rememberTx(body: any): TxInfo | null {
  if (!body || typeof body.id !== "string") return null;
  const info: TxInfo = {
    id: body.id,
    reference: typeof body.reference === "string" ? body.reference : undefined,
    idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
    reversal_of: typeof body.reversal_of === "string" ? body.reversal_of : null,
    created_at: typeof body.created_at === "string" ? body.created_at : undefined,
  };
  txCache.set(info.id, info);
  return info;
}

export async function getTransaction(transactionId: string): Promise<TxInfo> {
  const hit = txCache.get(transactionId);
  if (hit) return hit;
  const r = await creemCall("GET", `/v1/customer-credits/transactions/${encodeURIComponent(transactionId)}`);
  if (!r.ok) throw toError(r);
  const info = rememberTx(r.body);
  if (!info) throw new CreemError(502, "unexpected_reply", "Creem returned a transaction without an id", r.body);
  return info;
}

// ---------- the six contract functions ----------

export async function balance(accountId?: string): Promise<number> {
  const id = accountId ?? fleetAccountId();
  const r = await creemCall("GET", `${accountPath(id)}/balance`);
  if (!r.ok) throw toError(r);
  const n = Number(r.body?.balance);
  if (!Number.isFinite(n)) throw new CreemError(502, "unexpected_reply", "Creem returned a balance that is not a number", r.body);
  return n;
}

/** Status-level result of one debit, used by `debit` and by the parallel-debit demonstration. */
async function debitRaw(
  amount: number,
  reference: string,
  idempotencyKey: string,
  accountId: string,
): Promise<{ status: number; result: DebitResult }> {
  const amt = amountString(amount);
  if (amt === null) {
    return {
      status: 400,
      result: { ok: false, code: "other", status: 400, message: `Refused before calling Creem: amount must be a whole number above 0, got ${amount}.` },
    };
  }
  const r = await creemCall("POST", `${accountPath(accountId)}/debit`, { amount: amt, reference, idempotency_key: idempotencyKey });
  if (r.ok) {
    rememberTx(r.body);
    return { status: r.status, result: { ok: true, transactionId: String(r.body?.id), replay: r.replay } };
  }
  const d = describeCreemError(r.body, r.status);
  const code = d.code === "insufficient_balance" || d.code === "idempotency_key_mismatch" ? d.code : "other";
  return { status: r.status, result: { ok: false, code, status: r.status, message: d.message } };
}

/** Never throws on a refusal. Throws only when Creem cannot be reached. */
export async function debit(amount: number, reference: string, idempotencyKey: string, accountId?: string): Promise<DebitResult> {
  return (await debitRaw(amount, reference, idempotencyKey, accountId ?? fleetAccountId())).result;
}

export async function credit(
  amount: number,
  reference: string,
  idempotencyKey: string,
  accountId?: string,
): Promise<{ transactionId: string; replay: boolean }> {
  const amt = amountString(amount);
  if (amt === null) throw new CreemError(400, "invalid_amount", `Amount must be a whole number above 0, got ${amount}.`);
  const id = accountId ?? fleetAccountId();
  const r = await creemCall("POST", `${accountPath(id)}/credit`, { amount: amt, reference, idempotency_key: idempotencyKey });
  if (!r.ok) throw toError(r);
  rememberTx(r.body);
  return { transactionId: String(r.body?.id), replay: r.replay };
}

/** Safe to repeat: Creem returns the same reversal the second time and the balance does not move. */
export async function reverse(transactionId: string, accountId?: string): Promise<{ reversalId: string }> {
  const id = accountId ?? fleetAccountId();
  const r = await creemCall("POST", `${accountPath(id)}/reverse`, { transaction_id: transactionId });
  if (!r.ok) throw toError(r);
  rememberTx(r.body);
  return { reversalId: String(r.body?.id) };
}

export async function wallet(limit: number = CREEM.WALLET_ENTRIES): Promise<WalletView> {
  return walletFor(fleetAccountId(), limit);
}

export async function createCheckout(requestId: string): Promise<{ checkoutId: string; url: string }> {
  const s = readState();
  const r = await creemCall("POST", "/v1/checkouts", {
    product_id: s.product_id,
    request_id: requestId,
    customer: { id: s.customer_id },
    success_url: CREEM.SUCCESS_URL,
    metadata: { fleet_id: APP.FLEET_ID },
  });
  if (!r.ok) throw toError(r);
  const checkoutId = r.body?.id;
  const url = r.body?.checkout_url;
  if (typeof checkoutId !== "string" || typeof url !== "string") {
    throw new CreemError(502, "unexpected_reply", "Creem returned a checkout without an id or a URL", r.body);
  }
  updateState((st) => {
    st.checkouts[checkoutId] = { request_id: requestId, created_at: new Date().toISOString(), status: String(r.body.status ?? "pending"), granted_by: null };
    // keep the file small: drop the oldest unpaid checkouts
    const open = Object.entries(st.checkouts)
      .filter(([, c]) => !c.granted_by)
      .sort((a, b) => a[1].created_at.localeCompare(b[1].created_at));
    for (const [id] of open.slice(0, Math.max(0, open.length - CREEM.MAX_OPEN_CHECKOUTS))) delete st.checkouts[id];
  });
  return { checkoutId, url };
}

// ---------- ledger ----------

interface RawEntry {
  id: string;
  transaction_id: string;
  account_id?: string;
  side: "credit" | "debit";
  amount: string;
  created_at?: string;
}

/**
 * Creem lists entries oldest first, 100 at most per page. To show the newest ones the list is read
 * to its end once, then only the pages after the last entry seen are read on later calls.
 */
const entryCache = new Map<string, { entries: RawEntry[]; inflight: Promise<RawEntry[]> | null }>();

async function allEntries(accountId: string): Promise<RawEntry[]> {
  let slot = entryCache.get(accountId);
  if (!slot) {
    slot = { entries: [], inflight: null };
    entryCache.set(accountId, slot);
  }
  if (slot.inflight) return slot.inflight;
  const s = slot;
  s.inflight = (async () => {
    for (let page = 0; page < CREEM.ENTRIES_MAX_PAGES; page++) {
      const last = s.entries[s.entries.length - 1];
      const q = `limit=${CREEM.ENTRIES_PAGE}` + (last ? `&starting_after=${encodeURIComponent(last.id)}` : "");
      const r = await creemCall("GET", `${accountPath(accountId)}/entries?${q}`);
      if (!r.ok) throw toError(r);
      const data: RawEntry[] = Array.isArray(r.body?.data) ? r.body.data : [];
      const seen = new Set(s.entries.map((e) => e.id));
      for (const e of data) if (!seen.has(e.id)) s.entries.push(e);
      if (!r.body?.has_more || data.length === 0) break;
    }
    return s.entries;
  })().finally(() => {
    s.inflight = null;
  });
  return s.inflight;
}

/** Balance and the newest entries first. Reference and reversal_of come from each entry's transaction. */
export async function walletFor(accountId: string, limit: number = CREEM.WALLET_ENTRIES): Promise<WalletView> {
  const [bal, entries] = await Promise.all([balance(accountId), allEntries(accountId)]);
  const newest = entries.slice(-Math.max(0, limit)).reverse();
  const txs = await Promise.all(newest.map((e) => getTransaction(e.transaction_id).catch(() => null)));
  const mapped: LedgerEntry[] = newest.map((e, i) => {
    const tx = txs[i];
    const out: LedgerEntry = { id: e.id, transaction_id: e.transaction_id, side: e.side, amount: Number(e.amount) };
    if (tx?.reference !== undefined) out.reference = tx.reference;
    const created = e.created_at ?? tx?.created_at;
    if (created !== undefined) out.created_at = created;
    if (tx) out.reversal_of = tx.reversal_of;
    return out;
  });
  return {
    balance: bal,
    account_id: accountId,
    entries: mapped,
    fetched_at: new Date().toISOString(),
    run_started_at: demoRunStartedAt(),
  };
}

// ---------- accounts ----------

export interface CreditsAccount {
  id: string;
  customer_id: string;
  name: string;
  unit_label?: string;
  status?: string;
}

export async function listAccounts(customerId: string): Promise<CreditsAccount[]> {
  const r = await creemCall("GET", `/v1/customer-credits/accounts?limit=100&customer_id=${encodeURIComponent(customerId)}`);
  if (!r.ok) throw toError(r);
  return Array.isArray(r.body?.data) ? r.body.data : [];
}

// ---------- the parallel-debit demonstration ----------

export interface RaceResult {
  balance_before: number;
  results: { i: number; ok: boolean; status: number; code: string | null }[];
  balance_after: number;
  account_id: string;
}

/** Sets the race account to exactly RACE_BALANCE, then sends RACE_DEBITS debits at the same moment. */
export async function runRace(): Promise<RaceResult> {
  const acct = raceAccountId();
  const stamp = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const start = await balance(acct);
  if (start < CREEM.RACE_BALANCE) {
    await credit(CREEM.RACE_BALANCE - start, `race_fill_${stamp}`, `race_fill_${stamp}`, acct);
  } else if (start > CREEM.RACE_BALANCE) {
    const d = await debit(start - CREEM.RACE_BALANCE, `race_drain_${stamp}`, `race_drain_${stamp}`, acct);
    if (!d.ok) throw new CreemError(d.status, d.code, `Could not reset the race account: ${d.message}`);
  }
  const before = await balance(acct);
  if (before !== CREEM.RACE_BALANCE) {
    throw new CreemError(409, "race_account_busy", `The race account holds ${before}, expected ${CREEM.RACE_BALANCE}. Try again.`);
  }
  const raw = await Promise.all(
    Array.from({ length: CREEM.RACE_DEBITS }, (_, k) =>
      debitRaw(CREEM.RACE_DEBIT_AMOUNT, `race_${stamp}`, `race_${stamp}_${k + 1}`, acct),
    ),
  );
  const after = await balance(acct);
  return {
    balance_before: before,
    results: raw.map((x, k) => ({ i: k + 1, ok: x.result.ok, status: x.status, code: x.result.ok ? null : x.result.code })),
    balance_after: after,
    account_id: acct,
  };
}

// ---------- checkout settlement ----------

export interface CheckoutOutcome {
  status: string;
  granted_by: "creem" | "server" | null;
  balance: number;
}

export interface RedirectCheck {
  /** query parameter names, in the order Creem sent them */
  params: string[];
  signature_present: boolean;
  /** null when no signature was sent */
  signature_valid: boolean | null;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function decodeQueryPart(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

/**
 * Creem appends checkout_id, order_id, customer_id, subscription_id, product_id, request_id and signature
 * to success_url. The signature is the SHA-256 hex digest of "k=v|k=v|...|salt=<api key>", with the
 * parameters in the order they arrive and empty or null values left out.
 * Source: https://docs.creem.io/features/checkout/checkout-api#verifying-redirect-signatures
 */
export function verifyRedirect(rawQuery: string): RedirectCheck {
  const names: string[] = [];
  const parts: string[] = [];
  let signature: string | null = null;
  for (const pair of rawQuery.replace(/^\?/, "").split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const k = decodeQueryPart(eq < 0 ? pair : pair.slice(0, eq));
    const v = eq < 0 ? "" : decodeQueryPart(pair.slice(eq + 1));
    names.push(k);
    if (k === "signature") {
      signature = v;
      continue;
    }
    if (v === "" || v === "null") continue;
    parts.push(`${k}=${v}`);
  }
  if (signature === null) return { params: names, signature_present: false, signature_valid: null };
  const key = process.env.CREEM_TEST_KEY;
  if (!key) return { params: names, signature_present: true, signature_valid: false };
  const expected = crypto.createHash("sha256").update([...parts, `salt=${key}`].join("|")).digest("hex");
  return { params: names, signature_present: true, signature_valid: safeEqual(signature.toLowerCase(), expected) };
}

function readLastCheckout(): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(LAST_CHECKOUT_FILE, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Saves what Creem appended to success_url (names and whether the signature checked out; no values). */
export function recordRedirect(checkoutId: string, check: RedirectCheck): void {
  const last = readLastCheckout();
  const base = last && last.checkout_id === checkoutId ? last : { checkout_id: checkoutId };
  writeJson(LAST_CHECKOUT_FILE, { ...base, redirect: check, redirect_seen_at: new Date().toISOString() });
}

export function maskKey(key: string): string {
  return `****${key.slice(-4)}`;
}

/** Field names and value types only. No values. */
function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1)] : [];
  if (typeof v === "object") {
    if (depth > 6) return "object";
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = shapeOf(x, depth + 1);
    return o;
  }
  return typeof v;
}

function idOf(x: unknown): string | null {
  if (typeof x === "string") return x;
  if (x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string") return (x as { id: string }).id;
  return null;
}

interface LicenseFound {
  source: string;
  id?: string;
  key: string;
  status?: string;
  activation?: number;
  activation_limit?: number | null;
  expires_at?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function licenseFrom(obj: any, source: string): LicenseFound | null {
  if (!obj || typeof obj !== "object" || typeof obj.key !== "string" || !obj.key) return null;
  return {
    source,
    id: typeof obj.id === "string" ? obj.id : undefined,
    key: obj.key,
    status: obj.status,
    activation: obj.activation,
    activation_limit: obj.activation_limit,
    expires_at: obj.expires_at,
  };
}

/** Looks for a license key on the completed checkout, then on the customer's license list. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findLicense(checkout: any, customerId: string, productId: string): Promise<LicenseFound | null> {
  if (Array.isArray(checkout?.license_keys)) {
    for (const l of checkout.license_keys) {
      const f = licenseFrom(l, "checkout.license_keys");
      if (f) return f;
    }
  }
  const feats = Array.isArray(checkout?.feature) ? checkout.feature : checkout?.feature ? [checkout.feature] : [];
  for (const f of feats) {
    const found = licenseFrom(f?.license_key, "checkout.feature.license_key") ?? licenseFrom(f?.license, "checkout.feature.license");
    if (found) return found;
  }
  return findCustomerLicense(customerId, productId);
}

async function findCustomerLicense(customerId: string, productId: string): Promise<LicenseFound | null> {
  const r = await creemCall("GET", `/v1/customers/${encodeURIComponent(customerId)}/licenses?page_number=1&page_size=50`);
  if (!r.ok) return null;
  const items: unknown[] = Array.isArray(r.body?.items) ? r.body.items : Array.isArray(r.body?.data) ? r.body.data : [];
  const ours = items
    .map((l) => ({ l, f: licenseFrom(l, "customer licenses list") }))
    .filter((x): x is { l: unknown; f: LicenseFound } => x.f !== null && (x.l as { product_id?: string }).product_id === productId);
  // newest last in most lists; take the most recently created
  ours.sort((a, b) => String((a.l as { created_at?: string }).created_at ?? "").localeCompare(String((b.l as { created_at?: string }).created_at ?? "")));
  return ours.length ? ours[ours.length - 1].f : null;
}

interface CreemGrant {
  account_id: string;
  account_name: string;
  transaction_id: string;
  reference?: string;
  created_at?: string;
}

/**
 * Looks through every credits account of the customer for a credit of the pack's size, made after the
 * checkout was created, that this app did not write itself and that no other checkout has claimed.
 */
async function findCreemGrant(
  customerIds: string[],
  sinceMs: number,
  amount: number,
  /** transactions already matched to a checkout, and the server's own grants */
  claimed: Set<string>,
  /** the key the server uses for its own grant of this checkout */
  ownKey: string,
): Promise<{ grant: CreemGrant | null; accounts: CreditsAccount[] }> {
  const accounts: CreditsAccount[] = [];
  for (const cid of customerIds) for (const a of await listAccounts(cid)) if (!accounts.some((x) => x.id === a.id)) accounts.push(a);
  for (const a of accounts) {
    const entries = await allEntries(a.id);
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.side !== "credit" || Number(e.amount) !== amount) continue;
      if (e.created_at && Date.parse(e.created_at) < sinceMs) break;
      if (claimed.has(e.transaction_id)) continue;
      const tx = await getTransaction(e.transaction_id);
      if (tx.reversal_of) continue;
      const key = tx.idempotency_key ?? "";
      if (key === ownKey || OWN_KEY_PREFIXES.some((p) => key.startsWith(p))) continue;
      return { grant: { account_id: a.id, account_name: a.name, transaction_id: tx.id, reference: tx.reference, created_at: e.created_at }, accounts };
    }
  }
  return { grant: null, accounts };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const settling = new Map<string, Promise<CheckoutOutcome>>();

/**
 * Asks Creem for the checkout's status. When it is completed, makes sure the pack's credits were granted
 * exactly once: by Creem if it added them itself, otherwise by this server with idempotency key
 * checkout_<id>. Records which of the two happened. Safe to call any number of times.
 */
export function settleCheckout(checkoutId: string): Promise<CheckoutOutcome> {
  const running = settling.get(checkoutId);
  if (running) return running;
  const p = settleInner(checkoutId).finally(() => settling.delete(checkoutId));
  settling.set(checkoutId, p);
  return p;
}

async function settleInner(checkoutId: string): Promise<CheckoutOutcome> {
  const state = readState();
  const rec = state.checkouts[checkoutId];

  if (rec?.granted_by === "creem") return { status: rec.status, granted_by: "creem", balance: await balance() };
  const recheckOnly =
    rec?.granted_by === "server" && Date.now() - Date.parse(rec.settled_at ?? rec.created_at) < CREEM.GRANT_RECHECK_MS && !rec.server_grant_reversed;
  if (rec?.granted_by === "server" && !recheckOnly) return { status: rec.status, granted_by: "server", balance: await balance() };

  const r = await creemCall("GET", `/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`);
  if (!r.ok) throw toError(r);
  const co = r.body ?? {};
  const status = String(co.status ?? "unknown");
  const productId = idOf(co.product);
  if (productId !== state.product_id) {
    throw new CreemError(409, "wrong_product", "This checkout is not for the answers pack.");
  }
  if (status !== "completed") {
    if (rec && rec.status !== status) updateState((s) => { if (s.checkouts[checkoutId]) s.checkouts[checkoutId].status = status; });
    return { status, granted_by: null, balance: await balance() };
  }

  const customerId = idOf(co.customer) ?? state.customer_id;
  const customerIds = customerId === state.customer_id ? [customerId] : [customerId, state.customer_id];
  const units = Number.isSafeInteger(co.units) && co.units > 0 ? (co.units as number) : 1;
  const amount = APP.PACK.credits * units;
  const createdAt = rec?.created_at ?? co.order?.created_at ?? new Date(Date.now() - 3_600_000).toISOString();
  const sinceMs = Date.parse(createdAt) - CREEM.CLOCK_SLACK_MS;
  const ownKey = `checkout_${checkoutId}`;
  const claimed = new Set<string>();
  for (const [id, c] of Object.entries(state.checkouts)) {
    if (c.server_transaction_id) claimed.add(c.server_transaction_id);
    if (id !== checkoutId && c.creem_transaction_id) claimed.add(c.creem_transaction_id);
  }

  // 1. Did Creem add the credits itself? Give it a few seconds on the first look.
  let found = await findCreemGrant(customerIds, sinceMs, amount, claimed, ownKey);
  if (!recheckOnly) {
    const deadline = Date.now() + CREEM.GRANT_WAIT_MS;
    while (!found.grant && Date.now() < deadline) {
      await sleep(CREEM.GRANT_POLL_MS);
      found = await findCreemGrant(customerIds, sinceMs, amount, claimed, ownKey);
    }
  }
  if (recheckOnly && !found.grant) return { status, granted_by: "server", balance: await balance() };

  // 2. Grant, or undo our grant if Creem's arrived late.
  let grantedBy: "creem" | "server";
  let serverTx = rec?.server_transaction_id;
  let serverReversed = false;
  let targetAccount: string;
  if (found.grant) {
    grantedBy = "creem";
    targetAccount = found.grant.account_id;
    if (recheckOnly && serverTx) {
      await reverse(serverTx, rec?.account_id ?? state.active_account_id);
      serverReversed = true;
    }
  } else {
    grantedBy = "server";
    targetAccount = state.active_account_id;
    const c = await credit(amount, ownKey, ownKey, targetAccount);
    serverTx = c.transactionId;
  }

  // 3. License key: the full key goes only into data/creem.json.
  const license = await findLicense(co, customerId, state.product_id).catch(() => null);

  const settledAt = new Date().toISOString();
  const after = updateState((s) => {
    const prev = s.checkouts[checkoutId];
    s.checkouts[checkoutId] = {
      request_id: prev?.request_id ?? String(co.request_id ?? ""),
      created_at: prev?.created_at ?? createdAt,
      status,
      granted_by: grantedBy,
      settled_at: prev?.settled_at ?? settledAt,
      order_id: idOf(co.order),
      account_id: targetAccount,
      creem_transaction_id: found.grant?.transaction_id,
      server_transaction_id: serverTx,
      server_grant_reversed: serverReversed || undefined,
    };
    // use whichever account now holds the customer's purchased credits
    if (grantedBy === "creem") s.active_account_id = targetAccount;
    if (license) {
      s.license_key = license.key;
      s.license_id = license.id;
    }
  });

  // 4. A record the main session can inspect. Types and ids only; the license key is masked.
  const balances = await Promise.all(found.accounts.map((a) => balance(a.id).catch(() => null)));
  const last = readLastCheckout();
  writeJson(LAST_CHECKOUT_FILE, {
    ...(last && last.checkout_id === checkoutId ? { redirect: last.redirect, redirect_seen_at: last.redirect_seen_at } : {}),
    written_at: settledAt,
    checkout_id: checkoutId,
    status,
    granted_by: grantedBy,
    pack_credits: amount,
    creem_grant: found.grant,
    server_transaction_id: serverTx ?? null,
    server_grant_reversed: serverReversed,
    account_used_by_app: after.active_account_id,
    account_made_by_setup: after.account_id,
    customer_accounts: found.accounts.map((a, i) => ({ id: a.id, name: a.name, customer_id: a.customer_id, unit_label: a.unit_label, status: a.status, balance: balances[i] })),
    license: license
      ? { found: true, source: license.source, id: license.id, key_masked: maskKey(license.key), status: license.status, activation: license.activation, activation_limit: license.activation_limit, expires_at: license.expires_at }
      : { found: false },
    checkout_summary: {
      id: co.id,
      mode: co.mode,
      status: co.status,
      units: co.units,
      request_id: co.request_id,
      product_id: productId,
      customer_id: customerId,
      customer_is_demo_fleet: customerId === state.customer_id,
      order: co.order && typeof co.order === "object" ? { id: co.order.id, status: co.order.status, type: co.order.type, amount: co.order.amount, currency: co.order.currency, created_at: co.order.created_at } : co.order ?? null,
      has_license_keys_field: Array.isArray(co.license_keys),
      has_feature_field: co.feature !== undefined,
    },
    checkout_fields: Object.keys(co),
    checkout_shape: shapeOf(co),
  });

  return { status, granted_by: grantedBy, balance: await balance() };
}

// ---------- license ----------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function maskLicenseIn(v: any, fullKey: string): any {
  if (Array.isArray(v)) return v.map((x) => maskLicenseIn(x, fullKey));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = maskLicenseIn(x, fullKey);
    return o;
  }
  return typeof v === "string" && v.includes(fullKey) ? v.split(fullKey).join(maskKey(fullKey)) : v;
}

/**
 * Activates the stored fleet license key for one instance name and returns Creem's status and reply.
 * A refusal (for example the activation limit) is returned as it is. The key itself is masked in the reply.
 */
export async function activateLicense(instanceName: string): Promise<{ status: number; body: unknown }> {
  let state = readState();
  if (!state.license_key) {
    const found = await findCustomerLicense(state.customer_id, state.product_id);
    if (found) {
      state = updateState((s) => {
        s.license_key = found.key;
        s.license_id = found.id;
      });
    }
  }
  const key = state.license_key;
  if (!key) {
    return { status: 409, body: { error: "no_license_key", message: "No license key is stored yet. Buy a pack first; the key arrives with the paid checkout." } };
  }
  const r = await creemCall("POST", "/v1/licenses/activate", { key, instance_name: instanceName });
  const instanceId = r.ok ? r.body?.instance?.id : undefined;
  if (typeof instanceId === "string") rememberInstance(instanceId, instanceName, key);
  return { status: r.status, body: maskLicenseIn(r.body, key) };
}

// Activated instances are remembered so scripts/demo-reset.ts can free the seats again.
const INSTANCES_FILE = path.join(DATA_DIR, "license-instances.json");

export interface LicenseInstance {
  id: string;
  name: string;
  activated_at: string;
  /** the last characters of the license key this seat was activated on */
  key_tail?: string;
}

/** How many closing characters of a key identify it in the seat list. */
const KEY_TAIL_CHARS = 6;

function keyTail(key: string | undefined): string {
  return key ? key.slice(-KEY_TAIL_CHARS) : "";
}

function allInstances(): LicenseInstance[] {
  if (!fs.existsSync(INSTANCES_FILE)) return [];
  return JSON.parse(fs.readFileSync(INSTANCES_FILE, "utf8")) as LicenseInstance[];
}

/** Seats activated on the license key stored now. A new purchase brings a new key, which starts with no seats. */
export function readInstances(): LicenseInstance[] {
  const tail = keyTail(readState().license_key);
  return allInstances().filter((x) => x.key_tail === tail);
}

function rememberInstance(id: string, name: string, key: string): void {
  const rows = allInstances().filter((x) => x.id !== id);
  rows.push({ id, name, activated_at: new Date().toISOString(), key_tail: keyTail(key) });
  writeJson(INSTANCES_FILE, rows);
}

/** Frees every remembered seat on the stored license key. Returns the names freed. */
export async function deactivateAllInstances(): Promise<string[]> {
  const key = readState().license_key;
  if (!key) return [];
  const freed: string[] = [];
  const kept: LicenseInstance[] = [];
  for (const row of readInstances()) {
    const r = await creemCall("POST", "/v1/licenses/deactivate", { key, instance_id: row.id });
    if (r.ok) freed.push(row.name);
    else kept.push(row);
  }
  writeJson(INSTANCES_FILE, kept);
  return freed;
}

// ---------- customer portal ----------

/** One call: POST /v1/customers/billing. Source: https://docs.creem.io/features/customer-portal */
export async function portalLink(): Promise<string> {
  const s = readState();
  const r = await creemCall("POST", "/v1/customers/billing", { customer_id: s.customer_id });
  if (!r.ok) throw toError(r);
  const url = r.body?.customer_portal_link;
  if (typeof url !== "string") throw new CreemError(502, "unexpected_reply", "Creem returned no portal link", r.body);
  return url;
}

// ---------- webhooks ----------

const EVENTS_FILE = path.join(DATA_DIR, "creem-events.json");
/** events kept in data/creem-events.json */
const MAX_EVENTS = 200;

export interface CreemEvent {
  id: string;
  type: string;
  /** when Creem created the event */
  created_at: string | null;
  received_at: string;
  /** a few safe fields of the event's object: ids, status, amounts. No emails, no license keys. */
  object: Record<string, string | number | boolean | null>;
}

export function webhookEnabled(): boolean {
  return Boolean(process.env.CREEM_WEBHOOK_SECRET);
}

/** Header creem-signature = HMAC-SHA256 of the raw request body, hex, keyed with the webhook secret. */
export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.CREEM_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return safeEqual(signature.trim().toLowerCase(), expected);
}

const SAFE_EVENT_FIELDS = [
  "id", "object", "status", "mode", "request_id", "units", "amount", "currency", "type",
  "account_id", "customer_id", "bucket_name", "unit_label", "amount_minor_units", "balance_after_minor_units", "reference", "occurred_at",
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function safeEventObject(obj: any): CreemEvent["object"] {
  const out: CreemEvent["object"] = {};
  if (!obj || typeof obj !== "object") return out;
  for (const k of SAFE_EVENT_FIELDS) {
    const v = obj[k];
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  for (const k of ["product", "customer", "order", "subscription"]) {
    const id = idOf(obj[k]);
    if (id) out[`${k}_id`] = id;
  }
  if (obj.order && typeof obj.order === "object") {
    if (typeof obj.order.status === "string") out.order_status = obj.order.status;
    if (typeof obj.order.amount === "number") out.order_amount = obj.order.amount;
    if (typeof obj.order.currency === "string") out.order_currency = obj.order.currency;
  }
  if (Array.isArray(obj.license_keys)) out.license_keys = obj.license_keys.length;
  return out;
}

/** Oldest first, as stored. */
export function readEvents(): CreemEvent[] {
  try {
    const v = JSON.parse(fs.readFileSync(EVENTS_FILE, "utf8"));
    return Array.isArray(v) ? (v as CreemEvent[]) : [];
  } catch {
    return [];
  }
}

/** Appends one verified webhook event. A redelivery of the same event id is stored once. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function appendEvent(payload: any): CreemEvent {
  const created = payload?.created_at;
  const event: CreemEvent = {
    id: typeof payload?.id === "string" ? payload.id : `evt_local_${Date.now()}`,
    type: typeof payload?.eventType === "string" ? payload.eventType : typeof payload?.type === "string" ? payload.type : "unknown",
    created_at: typeof created === "number" ? new Date(created).toISOString() : typeof created === "string" ? created : null,
    received_at: new Date().toISOString(),
    object: safeEventObject(payload?.object),
  };
  const events = readEvents();
  if (!events.some((e) => e.id === event.id)) {
    events.push(event);
    writeJson(EVENTS_FILE, events.slice(-MAX_EVENTS));
  }
  return event;
}
