"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/lib/store";
import { failNext, fireRace, loadReceipts, repeatLast } from "@/lib/drone";
import styles from "./DroneConsole.module.css";

function clock(t: number): string {
  const d = new Date(t);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(
    d.getUTCSeconds(),
  ).padStart(2, "0")}`;
}

/** A reply line starts with its HTTP status. The code is coloured: 2xx mint, 402 orange, other failures red. */
function StatusText({ status, text }: { status?: number; text: string }) {
  const code = status === undefined ? "" : String(status);
  if (code === "" || !text.startsWith(code)) return <>{text}</>;
  const kind = status !== undefined && status < 300 ? "ok" : status === 402 ? "pay" : "fail";
  return (
    <>
      <span className={styles.code} data-kind={kind}>
        {code}
      </span>
      {text.slice(code.length)}
    </>
  );
}

export default function DroneConsole() {
  const lines = useStore((s) => s.lines);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadReceipts();
  }, []);

  // Keep the newest line in view. The log scrolls with its tab's body, not by itself.
  useEffect(() => {
    const el = scroller.current?.closest<HTMLElement>("[data-tab-body]");
    if (el && scroller.current && scroller.current.offsetParent !== null) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  return (
    <section className={styles.wrap} aria-label="Request log">
      <div className={styles.checks}>
        <button type="button" onClick={() => void repeatLast()} title="Send the last request again with the same Idempotency-Key. It is not charged twice.">
          Repeat last request
        </button>
        <button type="button" onClick={() => void fireRace()} title="Six debits at the same moment on a separate account">
          Six at once
        </button>
        <button type="button" onClick={() => void failNext()} title="Demo switch: the next answer fails so the refund can be shown">
          Fail next answer
        </button>
      </div>

      <div className={styles.lines} ref={scroller}>
        {lines.length === 0 ? (
          <p className={styles.empty}>No requests yet.</p>
        ) : (
          lines.map((l) => (
            <div key={l.id} className={`${styles.line} ${styles[l.kind] ?? ""}`}>
              <span className={styles.time}>{clock(l.t)}</span>
              <span className={styles.body}>
                <span className={styles.text}>
                  <StatusText status={l.status} text={l.text} />
                </span>
                {l.detail ? <span className={styles.detail}>{l.detail}</span> : null}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
