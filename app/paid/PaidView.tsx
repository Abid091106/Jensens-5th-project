"use client";

// The confirmation shown in the tab Creem returns the buyer to. That tab was opened by the app,
// so it can close itself; if the browser keeps it open, a link back to the app appears instead.

import Link from "next/link";
import { useEffect, useState } from "react";
import { APP } from "@/config/app";
import { fmtInt } from "@/lib/format";
import styles from "./paid.module.css";

/** The tab closes itself this long after a confirmed payment. */
const CLOSE_AFTER_MS = 2000;
/** If the tab is still open this long after that, the link back is shown. */
const LINK_AFTER_MS = 400;

export default function PaidView({ ok }: { ok: boolean }) {
  const [stillOpen, setStillOpen] = useState(false);

  useEffect(() => {
    if (!ok) return;
    const close = window.setTimeout(() => window.close(), CLOSE_AFTER_MS);
    const link = window.setTimeout(() => setStillOpen(true), CLOSE_AFTER_MS + LINK_AFTER_MS);
    return () => {
      window.clearTimeout(close);
      window.clearTimeout(link);
    };
  }, [ok]);

  if (!ok) {
    return (
      <main className={styles.wrap}>
        <div className={styles.card}>
          <h1 className={styles.title}>Payment not confirmed</h1>
          <p className={styles.text}>Creem has not reported this checkout as paid. The first tab keeps checking.</p>
          <Link className="btn" href="/">
            Back to {APP.PRODUCT_NAME}
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className={styles.wrap}>
      <div className={styles.card}>
        <svg className={styles.tick} width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
          <circle cx="28" cy="28" r="26.5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.35" />
          <path d="M17.5 28.5l7.2 7.2 14-15" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h1 className={styles.title}>Payment received</h1>
        <p className={styles.text}>{fmtInt(APP.PACK.credits)} credits were added. The drone continues in the first tab.</p>
        <div className={styles.after}>
          {stillOpen ? (
            <Link className="btn" href="/">
              Back to {APP.PRODUCT_NAME}
            </Link>
          ) : null}
        </div>
      </div>
    </main>
  );
}
