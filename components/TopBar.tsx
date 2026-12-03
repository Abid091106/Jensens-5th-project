"use client";

import { useEffect, useRef } from "react";
import { APP } from "@/config/app";
import { setViewMode, toggleFlat } from "@/lib/clientData";
import { floorHour, fmtDateTimeYear } from "@/lib/format";
import { useStore } from "@/lib/store";
import styles from "./TopBar.module.css";

/** How often the chip's clock is refreshed in live mode. */
const LIVE_CLOCK_MS = 1000;

export default function TopBar() {
  const mode = useStore((s) => s.mode);
  const flat = useStore((s) => s.flat);
  const timeRef = useRef<HTMLSpanElement>(null);

  // The cursor time changes on every frame of playback, so it is written straight to the
  // DOM here and never passes through React state.
  useEffect(() => {
    const el = timeRef.current;
    if (!el) return;
    let shown = "";
    const write = () => {
      const s = useStore.getState();
      const ms = s.mode === "live" ? Date.now() : s.playing ? floorHour(s.timeMs) : s.timeMs;
      const text = fmtDateTimeYear(ms, true);
      if (text !== shown) {
        shown = text;
        el.textContent = text;
      }
    };
    write();
    const unsubscribe = useStore.subscribe(write);
    const timer = mode === "live" ? window.setInterval(write, LIVE_CLOCK_MS) : null;
    return () => {
      unsubscribe();
      if (timer !== null) window.clearInterval(timer);
    };
  }, [mode]);

  return (
    <header className={`panel ${styles.root}`}>
      <h1 className={styles.name}>{APP.PRODUCT_NAME}</h1>
      <div className={styles.controls}>
        <div
          className={styles.clock}
          data-mode={mode}
          title={mode === "live" ? "Live: answers describe now" : "Replay: answers describe the moment under the timeline cursor"}
        >
          <span className={styles.dot} aria-hidden="true" />
          <span className={styles.mode}>{mode === "live" ? "Live" : "Replay"}</span>
          <span className={styles.time} ref={timeRef} />
        </div>
        <div className="seg" role="group" aria-label="Replay or live">
          <button type="button" aria-pressed={mode === "replay"} onClick={() => setViewMode("replay")}>
            Replay
          </button>
          <button type="button" aria-pressed={mode === "live"} onClick={() => setViewMode("live")}>
            Live
            <span className="key">L</span>
          </button>
        </div>
        <button type="button" className="btn" aria-pressed={flat} onClick={toggleFlat}>
          Flat map
          <span className="key">F</span>
        </button>
      </div>
    </header>
  );
}
