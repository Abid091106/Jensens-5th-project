"use client";

// The scripted mission as a slim strip: the waypoints from config/app.ts MISSION in a row, each a
// dot, a place and a date, and under them the outcome in two words once the stop has been answered.
// State is derived from the store: a receipt for the same point and moment means answered; the
// point being asked right now pulses.
// The strip is not shown until a mission is started or a stop has a result, and it can be closed.

import { MISSION } from "@/config/app";
import { fmtClock, fmtDay } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { LatLon, TrustAnswer } from "@/lib/types";
import styles from "./FlightPlan.module.css";

/** Two points are the same place when they differ by less than this many degrees. */
const SAME_POINT_DEG = 1e-3;

const WAYPOINTS = MISSION.map((w) => ({
  label: w.label,
  /** the place name alone: "Mariehamn, Åland" is shown as "Mariehamn" */
  short: w.label.split(/[ ,]/)[0],
  lat: w.lat,
  lon: w.lon,
  ms: Date.parse(w.at),
}));

type Tone = "ok" | "warm" | "sun";

function samePoint(a: LatLon, b: LatLon): boolean {
  return Math.abs(a.lat - b.lat) < SAME_POINT_DEG && Math.abs(a.lon - b.lon) < SAME_POINT_DEG;
}

/** Two words for the answer a waypoint got, shown under its name. The same split as the summary in lib/rule.ts. */
function outcome(r: TrustAnswer): { text: string; tone: Tone } {
  switch (r.verdict) {
    case "NO_KNOWN_ISSUE":
      return { text: "clear", tone: "ok" };
    case "NATURAL_RISK":
      return { text: "solar storm", tone: "sun" };
    case "INTERFERENCE_CAUSE_UNCERTAIN":
      return { text: "cause unclear", tone: "warm" };
    case "INTERFERENCE_NOT_NATURAL":
      return r.evidence.aircraft.pattern === "PERSISTENT" && r.evidence.notices.level !== "NEW"
        ? { text: "usual interference", tone: "warm" }
        : { text: "new interference", tone: "warm" };
  }
}

export default function FlightPlan() {
  const receipts = useStore((s) => s.receipts);
  const pending = useStore((s) => s.pending);
  const needsPayment = useStore((s) => s.payment !== null);
  const setAnswer = useStore((s) => s.setAnswer);
  // The waypoint the drone is at: its point is selected and the replay cursor sits on its moment.
  // The selector returns a small number, so playback does not re-render this strip.
  const active = useStore((s) => {
    const p = s.point;
    return p ? WAYPOINTS.findIndex((w) => w.ms === s.timeMs && samePoint(w, p)) : -1;
  });

  const strip = useStore((s) => s.missionStrip);
  const setStrip = useStore((s) => s.setMissionStrip);

  const stops = WAYPOINTS.map((w, i) => {
    const receipt = receipts.find((r) => Date.parse(r.as_of) === w.ms && samePoint(r.point, w));
    const asking = active === i && pending;
    const unpaid = !asking && !receipt && active === i && needsPayment;
    return { w, receipt, asking, unpaid };
  });
  const anyResult = stops.some((s) => s.receipt !== undefined || s.unpaid);
  if (strip === "hidden" || (strip === "auto" && !anyResult)) return null;

  return (
    <div className={`panel ${styles.root}`}>
      <ol className={styles.list} aria-label="Flight plan">
      {stops.map(({ w, receipt, asking, unpaid }) => {
        const result = receipt && !asking ? outcome(receipt) : null;
        const state = asking ? "asking" : result ? result.tone : unpaid ? "pay" : undefined;
        const words = asking ? "asking" : result ? result.text : unpaid ? "needs payment" : "not asked yet";
        // The second line: the outcome once there is one. Empty until then; its height is reserved in the CSS.
        const shown = result ? result.text : unpaid ? "needs payment" : "";
        return (
          <li key={`${w.label}-${w.ms}`} className={styles.step}>
            <button
              type="button"
              className={styles.stop}
              disabled={!receipt}
              title={`${w.label}, ${fmtDay(w.ms)} ${fmtClock(w.ms)} UTC: ${words}`}
              onClick={() => {
                if (receipt) setAnswer(receipt);
              }}
            >
              <span className={styles.dot} data-state={state} />
              <span className={styles.text}>
                <span className={styles.line}>
                  <span className={styles.name}>{w.short}</span>
                  <span className={styles.date}>{fmtDay(w.ms)}</span>
                </span>
                <span className={styles.outcome} data-state={state}>
                  {shown}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      </ol>
      <button
        type="button"
        className={`btn btn-bare btn-icon ${styles.close}`}
        aria-label="Hide the mission stops"
        title="Hide. Run mission shows it again."
        onClick={() => setStrip("hidden")}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
