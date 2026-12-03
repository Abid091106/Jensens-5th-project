"use client";

// The fleet's credits. The balance and the ledger are read from Creem through /api/wallet;
// this panel keeps no count of its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { APP } from "@/config/app";
import { run } from "@/lib/clientData";
import { buyCredits, grantTrial, refreshWallet, replayReceipt } from "@/lib/drone";
import {
  VERDICT_COLOR,
  VERDICT_TEXT,
  fmtClock,
  fmtDateTime,
  fmtDayYear,
  fmtInt,
  plural,
  safeHttpUrl,
  shortId,
} from "@/lib/format";
import { useStore } from "@/lib/store";
import type { LedgerEntry, ReceiptReplay, Source } from "@/lib/types";
import styles from "./Wallet.module.css";

/** The two optional feeds are read at most this often. */
const FEED_POLL_MS = 15_000;
const LEDGER_ROWS = 8;
const FEED_ROWS = 5;
/** Sources listed on each side of a receipt replay before the rest are counted. */
const REPLAY_ROWS = 4;
/** The balance is read again this often. */
const WALLET_POLL_MS = 15_000;
/** Receipts listed before the rest sit behind "Show all". */
const RECEIPTS_SHOWN = 6;
/** The message lib/drone.ts puts on a checkout made by the Buy button, as against a 402. */
const CHECKOUT_MADE = "Checkout created.";

// ---------- optional feeds ----------

interface EventLine {
  id: string;
  type: string;
  at: string | null;
  detail: string;
}

interface WatchFeed {
  monitors: { id: string; name: string; nextRunAt: string | null }[];
  results: { url: string; title: string; domain: string; at: string | null }[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** GET /api/creem/events. Null unless the endpoint says it is enabled. Every stored event passed its signature check. */
function readEvents(body: unknown): EventLine[] | null {
  if (!isRecord(body) || body.enabled !== true || !Array.isArray(body.events)) return null;
  return body.events.filter(isRecord).map((e, i) => {
    const obj = isRecord(e.object) ? e.object : {};
    const detail = [str(obj.status), str(obj.id)].filter((x): x is string => x !== null).join(" ");
    return {
      id: str(e.id) ?? `event-${i}`,
      type: str(e.type) ?? "unknown",
      at: str(e.created_at) ?? str(e.received_at),
      detail,
    };
  });
}

/** GET /api/monitors. Null unless the endpoint says it is enabled. */
function readWatch(body: unknown): WatchFeed | null {
  if (!isRecord(body) || body.enabled !== true) return null;
  const monitors = (Array.isArray(body.monitors) ? body.monitors : []).filter(isRecord).map((m, i) => ({
    id: str(m.id) ?? `monitor-${i}`,
    name: str(m.region_name) ?? str(m.name) ?? str(m.query) ?? "monitor",
    nextRunAt: str(m.next_run_at),
  }));
  const results = (Array.isArray(body.results) ? body.results : [])
    .filter(isRecord)
    .map((r) => ({
      url: str(r.url) ?? "",
      title: str(r.title) ?? str(r.url) ?? "",
      domain: str(r.domain) ?? "",
      at: str(r.acquired_at) ?? str(r.matched_at),
    }))
    .filter((r) => r.url !== "");
  return { monitors, results };
}

/**
 * Polls an optional feed. A feed whose endpoint is off or absent stays hidden and is not asked
 * again: both feeds are switched on by server settings, which need a restart to change.
 */
function useFeed<T>(url: string, read: (body: unknown) => T | null): T | null {
  const [feed, setFeed] = useState<T | null>(null);
  useEffect(() => {
    let mounted = true;
    let timer: number | null = null;
    let enabled = false;
    const poll = async () => {
      let next: T | null = null;
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok) next = read(await res.json());
      } catch {
        next = null;
      }
      if (!mounted) return;
      if (next !== null) {
        enabled = true;
        setFeed(next);
      }
      if (enabled) timer = window.setTimeout(poll, FEED_POLL_MS);
    };
    void poll();
    return () => {
      mounted = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [url, read]);
  return feed;
}

// ---------- panel ----------

export default function Wallet() {
  const wallet = useStore((s) => s.wallet);
  const payment = useStore((s) => s.payment);
  const receipts = useStore((s) => s.receipts);
  const replay = useStore((s) => s.replay);
  const pending = useStore((s) => s.pending);
  const setAnswer = useStore((s) => s.setAnswer);
  const setReplay = useStore((s) => s.setReplay);

  const events = useFeed("/api/creem/events", readEvents);
  const watch = useFeed("/api/monitors", readWatch);

  // one action at a time; the buttons show which one is running
  const [busy, setBusy] = useState<string | null>(null);
  const act = (name: string, label: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(name);
    void run(label, action).finally(() => setBusy(null));
  };
  const [showAll, setShowAll] = useState(false);

  // The balance is read again after every request and on a timer, so there is no refresh button.
  useEffect(() => {
    if (!pending) void refreshWallet();
  }, [pending, receipts.length]);
  useEffect(() => {
    const timer = window.setInterval(() => void refreshWallet(), WALLET_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Buy credits goes straight to the Creem checkout. The tab is opened inside the click, which the
  // browser allows, and pointed at the checkout once Creem has made one. If the tab was blocked,
  // the checkout link takes the place of this button.
  const buy = () => {
    if (busy !== null) return;
    const tab = window.open("", "_blank");
    const before = useStore.getState().payment?.checkout_id ?? null;
    act("buy", "Checkout", async () => {
      let url: string | null = null;
      try {
        await buyCredits();
        const made = useStore.getState().payment;
        url = made && made.checkout_id !== before ? safeHttpUrl(made.checkout_url) : null;
      } finally {
        if (tab) {
          if (url) {
            tab.opener = null;
            tab.location.href = url;
          } else {
            tab.close();
          }
        }
      }
    });
  };

  // After a demo reset only the entries made since are listed, so the list starts empty.
  const since = wallet?.run_started_at ? Date.parse(wallet.run_started_at) : 0;
  const entries = wallet
    ? wallet.entries.filter((e) => e.reference !== "demo_reset" && (!e.created_at || Date.parse(e.created_at) >= since)).slice(0, LEDGER_ROWS)
    : [];

  const payUrl = payment ? safeHttpUrl(payment.checkout_url) : null;
  const empty = wallet !== null && wallet.balance <= 0;
  const freeAnswers = Math.floor(APP.TRIAL_CREDITS / APP.PRICE_ANSWER);
  // the newest few receipts, and always the one whose replay is open
  const shown = receipts.filter(
    (r, i) => showAll || i < RECEIPTS_SHOWN || (replay !== null && r.receipt_id === replay.receipt_id),
  );

  return (
    <section className={styles.root} aria-label="Wallet">
      <div className={styles.top}>
        <div title={wallet ? `Account ${wallet.account_id}, read ${fmtClock(wallet.fetched_at)} UTC` : "The balance has not been read yet"}>
          <span className={styles.balance}>{wallet ? fmtInt(wallet.balance) : "–"}</span>
          <span className={styles.unit}>credits</span>
          <span className="by" title="Creem holds the credits, takes the payment and keeps the ledger">
            Creem
          </span>
        </div>
        <div className={styles.actions}>
          {empty && !payment && receipts.length === 0 ? (
            <button
              type="button"
              className="btn"
              disabled={busy !== null}
              title={`Grants ${APP.TRIAL_CREDITS} credits, once per fleet`}
              onClick={() => act("trial", "Trial", grantTrial)}
            >
              Get {freeAnswers} free {plural(freeAnswers, "answer", "answers")}
            </button>
          ) : null}
          {payUrl ? (
            <a className="btn btn-solid" href={payUrl} target="_blank" rel="noopener noreferrer" title={`${APP.PACK.name}. Creem checkout in test mode.`}>
              Open Creem checkout
            </a>
          ) : (
            <button
              type="button"
              className={empty ? "btn btn-solid" : "btn"}
              disabled={busy !== null}
              title={`${APP.PACK.name}. Opens the Creem checkout in a new tab. Test mode.`}
              onClick={buy}
            >
              {busy === "buy" ? "Opening checkout" : "Buy credits"}
            </button>
          )}
        </div>
      </div>
      {payment ? (
        <p className={styles.payNote} role="status">
          {payment.message === CHECKOUT_MADE
            ? "Checkout ready. Test mode."
            : payment.balance <= 0
              ? "Out of credits. The drone passed this pay link to its operator."
              : payment.message}
          {payUrl ? "" : " The checkout link is not a web address."}
        </p>
      ) : null}

      <div className={styles.body}>
        <LicenseBlock balance={wallet ? wallet.balance : null} />

        <h3 className={styles.blockTitle}>
          Receipts
          <span className="by" title="A replay searches the web again as it stood at the receipt's moment, with Keenable">
            replay by Keenable
          </span>
        </h3>
        {receipts.length === 0 ? (
          <p className={styles.none}>No receipts yet.</p>
        ) : (
          <ul className={styles.receipts}>
            {shown.map((r) => (
              <li key={r.receipt_id}>
                <div className={styles.receipt}>
                  <button
                    type="button"
                    className={styles.receiptMain}
                    title={`Show this receipt in the answer panel. ${r.receipt_id}`}
                    onClick={() => setAnswer(r)}
                  >
                    <span className={styles.dot} style={{ background: VERDICT_COLOR[r.verdict] }} aria-hidden="true" />
                    <span className={styles.receiptText}>{VERDICT_TEXT[r.verdict]}</span>
                    <span className={styles.receiptSub}>{fmtDateTime(r.as_of)}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={busy !== null}
                    title="Search the web again as it stood at this receipt's moment"
                    onClick={() => act(`replay:${r.receipt_id}`, "Receipt replay", () => replayReceipt(r.receipt_id))}
                  >
                    {busy === `replay:${r.receipt_id}`
                      ? "Replaying"
                      : `Replay · ${APP.PRICE_REPLAY} ${plural(APP.PRICE_REPLAY, "credit", "credits")}`}
                  </button>
                </div>
                {replay && replay.receipt_id === r.receipt_id ? (
                  <ReplayBlock replay={replay} onClose={() => setReplay(null)} />
                ) : null}
              </li>
            ))}
            {receipts.length > RECEIPTS_SHOWN ? (
              <li>
                <button type="button" className={styles.showAll} onClick={() => setShowAll(!showAll)}>
                  {showAll ? `Show the newest ${RECEIPTS_SHOWN}` : `Show all ${receipts.length}`}
                </button>
              </li>
            ) : null}
          </ul>
        )}

        <details className={`disc ${styles.more}`}>
          <summary>
            <span>Creem ledger</span>
          </summary>
          <div className={styles.moreBody}>
            {entries.length === 0 ? (
              <p className={styles.none}>{wallet ? "No ledger entries yet." : "The ledger has not been read yet."}</p>
            ) : (
              <ul className={styles.list}>
                {entries.map((e) => (
                  <LedgerRow key={e.id} e={e} />
                ))}
              </ul>
            )}
            {events && events.length > 0 ? (
              <>
                <div className={`label ${styles.subHead}`} title="Signed webhooks from Creem. Each signature was checked.">
                  Creem events
                </div>
                <ul className={styles.list}>
                  {events.slice(0, FEED_ROWS).map((ev) => (
                    <li key={ev.id} className={styles.feedLine}>
                      <span className="mono">{ev.type}</span>
                      <span className={styles.feedSub}>
                        {ev.at ? fmtDateTime(ev.at) : "time not given"}
                        {ev.detail ? <span className="mono"> {ev.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        </details>

        {watch ? (
          <details className={`disc ${styles.more}`}>
            <summary>
              <span>Keenable monitors · {watch.monitors.length}</span>
            </summary>
            <div className={styles.moreBody}>
              {watch.results.length === 0 ? (
                <p className={styles.none}>
                  {watch.monitors.length > 0
                    ? `Watching ${watch.monitors.map((m) => m.name).join(", ")}. No result yet.`
                    : "No monitor has been created yet."}
                </p>
              ) : (
                <ul className={styles.list}>
                  {watch.results.slice(0, FEED_ROWS).map((r, i) => (
                    <li key={`${r.url}-${i}`} className={styles.feedLine}>
                      <SourceTitle url={r.url} title={r.title} />
                      <span className={styles.feedSub}>
                        {r.domain}
                        {r.at ? `, collected ${fmtDateTime(r.at)}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        ) : null}
      </div>
    </section>
  );
}

interface LicenseView {
  found: boolean;
  key_masked: string | null;
  limit: number;
  seats: { name: string; activated_at: string }[];
}

/** The license key that arrives with a paid pack. Each drone that uses it takes one seat; Creem enforces the limit. */
function LicenseBlock({ balance }: { balance: number | null }) {
  const [lic, setLic] = useState<LicenseView | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const addLine = useStore((s) => s.addLine);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/license", { cache: "no-store" });
      if (res.ok) setLic((await res.json()) as LicenseView);
    } catch {
      // the block stays as it is; the next balance change reads it again
    }
  }, []);

  // the key arrives with a payment, so read again whenever the balance changes
  useEffect(() => {
    void load();
  }, [load, balance]);

  if (!lic || !lic.found) return null;
  const next = `drone-${String(lic.seats.length + 1).padStart(2, "0")}`;

  const activate = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    addLine({ kind: "request", text: "POST /api/license/activate", detail: `{"drone":"${next}"}` });
    try {
      const res = await fetch("/api/license/activate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ drone: next }),
      });
      const body = (await res.json().catch(() => null)) as { message?: string; activation?: number } | null;
      if (res.ok) {
        addLine({
          kind: "response",
          status: res.status,
          text: `${res.status} license active on ${next}`,
          detail: `Seat ${body?.activation ?? lic.seats.length + 1} of ${lic.limit}, counted by Creem.`,
        });
      } else {
        const why = body?.message ?? "Creem refused the activation.";
        setRefusal(why);
        addLine({ kind: "error", status: res.status, text: `${res.status} ${why}`, detail: `Creem allows ${lic.limit} drones on this key.` });
      }
    } catch {
      setRefusal("The activation request did not reach the server.");
    } finally {
      await load();
      setBusy(false);
    }
  };

  return (
    <div className={styles.license}>
      <span title={lic.seats.length > 0 ? lic.seats.map((x) => x.name).join(", ") : "One key for the fleet. Each drone that uses it takes one seat."}>
        Fleet key <span className="mono">{lic.key_masked}</span>
        <span className={styles.sep}> · </span>
        {lic.seats.length} of {lic.limit} drones
        <span className={styles.sep}> · </span>
      </span>
      <button
        type="button"
        className={`link ${styles.textBtn}`}
        disabled={busy}
        title={`Activates the key on ${next}. Creem counts the drones and refuses the one after the limit.`}
        onClick={() => void activate()}
      >
        {busy ? "Adding" : "Add a drone"}
      </button>
      {refusal ? <span className={styles.licenseRefused}>{refusal}</span> : null}
    </div>
  );
}

/** Then against now, right under the receipt it belongs to. */
function ReplayBlock({ replay, onClose }: { replay: ReceiptReplay; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [replay.replayed_at]);

  return (
    <div className={styles.replay} ref={box}>
      <div className={styles.replayHead}>
        <span className={styles.replayWhen}>The web as of {fmtDateTime(replay.query_time)}</span>
        <button type="button" className={`btn btn-bare btn-icon ${styles.close}`} aria-label="Close the replay" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className={styles.replayCols}>
        <ReplayList title={`Knowable then · ${replay.knowable_then.length}`} items={replay.knowable_then} />
        <ReplayList title={`Known now · ${replay.known_now.length}`} items={replay.known_now} />
      </div>
      <p className={styles.feedSub}>
        {fmtInt(replay.billing.credits_charged)} {plural(replay.billing.credits_charged, "credit", "credits")} charged.
      </p>
    </div>
  );
}

function ReplayList({ title, items }: { title: string; items: Source[] }) {
  const more = items.length - REPLAY_ROWS;
  return (
    <div className={styles.replayCol}>
      <div className={styles.replayTitle}>{title}</div>
      {items.length === 0 ? (
        <p className={styles.none}>None.</p>
      ) : (
        <ul className={styles.list}>
          {items.slice(0, REPLAY_ROWS).map((s, i) => (
            <li key={`${s.url}-${i}`} className={styles.feedLine}>
              <SourceTitle url={s.url} title={s.title} />
              <span className={styles.feedSub}>collected {fmtDayYear(s.acquired_at)}</span>
            </li>
          ))}
          {more > 0 ? <li className={styles.feedSub}>and {more} more</li> : null}
        </ul>
      )}
    </div>
  );
}

/** A third-party title, shown only as a quoted title. */
function SourceTitle({ url, title }: { url: string; title: string }) {
  const href = safeHttpUrl(url);
  return href ? (
    <a className={`link ${styles.clamp}`} href={href} target="_blank" rel="noopener noreferrer" title={title}>
      “{title}”
    </a>
  ) : (
    <span className={styles.clamp} title={title}>
      “{title}”
    </span>
  );
}

function LedgerRow({ e }: { e: LedgerEntry }) {
  const reversal = Boolean(e.reversal_of);
  return (
    <li className={styles.entry} data-side={e.side}>
      <span className={styles.entryAmount}>
        {e.side === "credit" ? "+" : "−"}
        {fmtInt(e.amount)}
      </span>
      <span className={styles.entryMain}>
        <span className={styles.entryTop}>
          <span className={styles.entrySide}>{e.side}</span>
          {reversal ? <span className="chip">Reversal</span> : null}
          <span className={`mono ${styles.entryRef}`} title={e.reference}>
            {e.reference ?? "no reference"}
          </span>
        </span>
        <span className={styles.feedSub}>
          <span className="mono" title={e.transaction_id}>
            {shortId(e.transaction_id)}
          </span>
          {e.created_at ? `, ${fmtDateTime(e.created_at)}` : ""}
          {e.reversal_of ? (
            <>
              , reverses <span className="mono">{shortId(e.reversal_of)}</span>
            </>
          ) : null}
        </span>
      </span>
    </li>
  );
}

function CloseIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
