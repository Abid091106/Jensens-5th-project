"use client";

// The one screen. The map fills the viewport; the panels float over it and let the pointer
// through everywhere else. All state lives in lib/store.ts.

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import FlightPlan from "@/components/FlightPlan";
import SidePanel from "@/components/SidePanel";
import HowItWorks, { DATA_CREDITS } from "@/components/HowItWorks";
import MapKey from "@/components/MapKey";
import SourceCard from "@/components/SourceCard";
import Timeline from "@/components/Timeline";
import TopBar from "@/components/TopBar";
import { startMission, toggleFlat, togglePlay, toggleViewMode, useClientData } from "@/lib/clientData";
import { useStore } from "@/lib/store";
import styles from "./page.module.css";

// The map draws with WebGL and reads `window`, so it is never rendered on the server.
const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });

const TEXT_FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** The loading screen stays at least this long, so the map's first images are in place behind it. */
const SPLASH_MIN_MS = 1400;
/** Matches the opacity transition of .splash in page.module.css. */
const SPLASH_FADE_MS = 600;

/** Covers the screen while the data and the map load, then fades out and is removed. */
function Splash({ done }: { done: boolean }) {
  const [minPassed, setMinPassed] = useState(false);
  const [removed, setRemoved] = useState(false);
  const hide = done && minPassed;

  useEffect(() => {
    const t = setTimeout(() => setMinPassed(true), SPLASH_MIN_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!hide) return;
    const t = setTimeout(() => setRemoved(true), SPLASH_FADE_MS);
    return () => clearTimeout(t);
  }, [hide]);

  if (removed) return null;
  return (
    <div className={styles.splash} data-hide={hide} aria-hidden={hide}>
      <p className={styles.splashName}>Interferon</p>
      <p className={styles.splashLine}>Can I trust my GPS here, right now?</p>
      <div className={styles.splashBar}>
        <span />
      </div>
      <p className={styles.splashNote}>Loading aircraft reports, official notices and space weather</p>
    </div>
  );
}

export default function Page() {
  const status = useClientData();

  // Keys: space play or pause, F flat map, L live or replay, M run mission, ? the drawer, Esc close.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && (target.isContentEditable || TEXT_FIELD_TAGS.has(target.tagName))) return;

      switch (e.key) {
        case " ":
          e.preventDefault();
          // A focused button would also act on space. Drop its focus so the key does one thing.
          if (target && target !== document.body) target.blur();
          if (!e.repeat) togglePlay();
          break;
        case "f":
        case "F":
          if (!e.repeat) toggleFlat();
          break;
        case "l":
        case "L":
          if (!e.repeat) toggleViewMode();
          break;
        case "m":
        case "M":
          if (!e.repeat) startMission();
          break;
        case "?": {
          const s = useStore.getState();
          if (!e.repeat) s.setHowOpen(!s.howOpen);
          break;
        }
        case "Escape": {
          const s = useStore.getState();
          s.setHowOpen(false);
          s.setSelectedSource(null);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <main className={styles.shell}>
      <div className={styles.map}>
        <MapView />
      </div>

      <div className={styles.overlay}>
        <div className={styles.top}>
          <TopBar />
          <FlightPlan />
        </div>

        <div className={styles.source}>
          <SourceCard />
        </div>

        {status.state === "ready" ? (
          <div className={styles.mapKey}>
            <MapKey />
          </div>
        ) : null}

        <div className={styles.bottom}>
          {status.state === "ready" ? (
            <div className={styles.timeline}>
              <Timeline />
            </div>
          ) : (
            <p className={`panel ${styles.status}`} role="status">
              {status.state === "error" ? status.message : "Loading data."}
            </p>
          )}
          <p className={`panel ${styles.credits}`} title={DATA_CREDITS}>
            {DATA_CREDITS}
          </p>
        </div>

        <div className={styles.right}>
          <SidePanel />
        </div>
      </div>

      <HowItWorks />
      <Splash done={status.state === "ready" || status.state === "error"} />
    </main>
  );
}
