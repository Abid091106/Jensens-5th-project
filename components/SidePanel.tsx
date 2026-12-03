"use client";

// The one panel on the right. Always visible at its top: Run mission and the receiver choice.
// Under them a tab row; only the selected tab's content shows, and the body scrolls as one area.
// The tab changes by itself when an answer arrives, when a pay link arrives, and when a payment
// is confirmed. A click on a tab holds until the next of those.

import { Suspense, useEffect, useRef, useState } from "react";
import { MISSION } from "@/config/app";
import { startMission } from "@/lib/clientData";
import { useStore } from "@/lib/store";
import type { Receiver } from "@/lib/types";
import DroneConsole from "./DroneConsole";
import SpaceWeather from "./SpaceWeather";
import VerdictCard from "./VerdictCard";
import Wallet from "./Wallet";
import styles from "./SidePanel.module.css";

type Tab = "answer" | "wallet" | "space" | "log";

const TABS: { id: Tab; label: string }[] = [
  { id: "answer", label: "Answer" },
  { id: "wallet", label: "Wallet" },
  { id: "space", label: "Space weather" },
  { id: "log", label: "Log" },
];

const RECEIVERS: { id: Receiver; label: string; title: string }[] = [
  { id: "precise", label: "Centimetre (RTK)", title: "Centimetre positioning, RTK or PPP. Sensitive to solar activity." },
  { id: "standard", label: "Ordinary", title: "Ordinary metre-level GPS" },
];

export default function SidePanel() {
  const [tab, setTab] = useState<Tab>("answer");
  const receiver = useStore((s) => s.receiver);
  const setReceiver = useStore((s) => s.setReceiver);
  const pending = useStore((s) => s.pending);
  const owing = useStore((s) => s.payment !== null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.payment !== prev.payment) {
          // a pay link has arrived, or the payment for one has been confirmed
          if (s.payment) setTab("wallet");
          else if (prev.payment) setTab("answer");
        } else if (s.answer !== prev.answer && s.answer) {
          setTab("answer");
        }
      }),
    [],
  );

  // each tab starts at its top; the log starts at its newest line
  useEffect(() => {
    const el = body.current;
    if (el) el.scrollTop = tab === "log" ? el.scrollHeight : 0;
  }, [tab]);

  return (
    <aside className={`panel ${styles.root}`} aria-label="Drone">
      <div className={styles.head}>
        <button
          type="button"
          className={styles.run}
          onClick={startMission}
          title={`${MISSION.length} questions along the flight plan`}
        >
          Run mission
          {pending ? <span className={styles.busy} aria-label="Waiting for a reply" /> : <span className="key">M</span>}
        </button>
        <div className={styles.receiver}>
          <span className={styles.receiverLabel}>Receiver</span>
          <div className="seg" role="group" aria-label="Receiver">
            {RECEIVERS.map((r) => (
              <button key={r.id} type="button" aria-pressed={receiver === r.id} title={r.title} onClick={() => setReceiver(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={styles.tabs} role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={styles.tab}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "wallet" && owing ? <span className={styles.flag} aria-label="A pay link is waiting" /> : null}
          </button>
        ))}
      </div>

      <div className={styles.body} ref={body} data-tab-body>
        <div className={styles.pane} role="tabpanel" hidden={tab !== "answer"}>
          <VerdictCard />
        </div>
        <div className={styles.pane} role="tabpanel" hidden={tab !== "wallet"}>
          <Wallet />
        </div>
        <div className={styles.pane} role="tabpanel" hidden={tab !== "space"}>
          <SpaceWeather />
        </div>
        <div className={styles.pane} role="tabpanel" hidden={tab !== "log"}>
          <Suspense fallback={null}>
            <DroneConsole />
          </Suspense>
        </div>
      </div>
    </aside>
  );
}
