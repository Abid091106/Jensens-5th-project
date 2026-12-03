"use client";

// Loads the four data files into the store, and holds the small view actions that the
// top bar, the timeline and the keyboard share. Owned by the Panels workstream.

import { useEffect, useState, useSyncExternalStore } from "react";
import { refreshWallet, runMission } from "./drone";
import { HOUR_MS } from "./format";
import { displayRange, useStore, type ClientData } from "./store";
import type { SunEvidence } from "./types";

// ---------- data files ----------

type FileKey = keyof ClientData;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The least each file must contain for the panels to draw. Anything less is reported, not guessed. */
const DATA_FILES: { key: FileKey; url: string; path: string; ok: (v: unknown) => boolean }[] = [
  {
    key: "aircraft",
    url: "/data/aircraft.json",
    path: "public/data/aircraft.json",
    ok: (v) =>
      isRecord(v) &&
      Array.isArray(v.days) &&
      v.days.length > 0 &&
      typeof v.display_start === "number" &&
      Number.isInteger(v.display_start) &&
      v.display_start >= 0 &&
      v.display_start < v.days.length &&
      Array.isArray(v.knowable_from) &&
      v.knowable_from.length === v.days.length &&
      Array.isArray(v.box_hot) &&
      v.box_hot.length === v.days.length &&
      Array.isArray(v.hexes) &&
      Array.isArray(v.good) &&
      v.good.length === v.days.length &&
      Array.isArray(v.bad) &&
      v.bad.length === v.days.length,
  },
  {
    key: "sun",
    url: "/data/sun.json",
    path: "public/data/sun.json",
    ok: (v) => isRecord(v) && Array.isArray(v.daily_max) && Array.isArray(v.kp3h),
  },
  {
    key: "notices",
    url: "/data/notices.json",
    path: "public/data/notices.json",
    ok: (v) => isRecord(v) && Array.isArray(v.notices),
  },
  {
    key: "sources",
    url: "/data/sources.json",
    path: "public/data/sources.json",
    ok: (v) => isRecord(v) && Array.isArray(v.sources) && isRecord(v.stats),
  },
];

type Problem = "missing" | "not valid JSON" | "not in the expected shape";

async function readDataFile(f: (typeof DATA_FILES)[number]): Promise<{ value: unknown } | { problem: Problem }> {
  let res: Response;
  try {
    res = await fetch(f.url);
  } catch {
    return { problem: "missing" };
  }
  if (!res.ok) return { problem: "missing" };
  let value: unknown;
  try {
    value = await res.json();
  } catch {
    return { problem: "not valid JSON" };
  }
  return f.ok(value) ? { value } : { problem: "not in the expected shape" };
}

export type DataStatus =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "error"; message: string };

async function loadOnce(): Promise<DataStatus> {
  const results = await Promise.all(DATA_FILES.map(readDataFile));
  const problems: string[] = [];
  const loaded: Partial<Record<FileKey, unknown>> = {};
  results.forEach((r, i) => {
    const f = DATA_FILES[i];
    if ("problem" in r) problems.push(r.problem === "missing" ? `Missing data file: ${f.path}.` : `Data file ${f.path} is ${r.problem}.`);
    else loaded[f.key] = r.value;
  });
  if (problems.length > 0) return { state: "error", message: problems.join(" ") };
  // The shape checks above passed; the files are written by this project's own scripts.
  useStore.getState().setData(loaded as unknown as ClientData);
  return { state: "ready" };
}

let loadPromise: Promise<DataStatus> | null = null;

/** Fetches the four files once per page load, however many components ask. */
export function loadClientData(): Promise<DataStatus> {
  if (!loadPromise) {
    loadPromise = loadOnce();
    void run("Wallet refresh", refreshWallet);
  }
  return loadPromise;
}

/** Starts the load on mount and reports its state. */
export function useClientData(): DataStatus {
  const [status, setStatus] = useState<DataStatus>({ state: "loading" });
  useEffect(() => {
    let mounted = true;
    void loadClientData().then((s) => {
      if (mounted) setStatus(s);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return status;
}

// ---------- actions ----------

/** Runs a client action. A failure is written to the drone console instead of being lost. */
export async function run(label: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (e) {
    useStore.getState().addLine({
      kind: "error",
      text: `${label} failed.`,
      detail: e instanceof Error ? e.message : String(e),
    });
  }
}

// ---------- playback and view ----------

/** Playback speed the store starts with, in days of replay per second. The speed control multiplies it. */
export const BASE_SPEED = useStore.getState().speed;
export const SPEED_STEPS = [0.5, 1, 2] as const;

/** Clicking or dragging the timeline lands on a whole step of this size. */
const SCRUB_STEP_MS = HOUR_MS;
/** Within this distance of the end, pressing play starts again from the beginning. */
const END_SLACK_MS = 1000;

export function togglePlay(): void {
  const s = useStore.getState();
  if (!s.data) return;
  if (s.playing) {
    s.setPlaying(false);
    return;
  }
  const [start, end] = displayRange(s.data.aircraft);
  const wasLive = s.mode === "live";
  if (wasLive) s.setMode("replay");
  if (wasLive || s.timeMs >= end - END_SLACK_MS || s.timeMs < start) s.setTime(start);
  s.setPlaying(true);
}

/** Live mode stops playback and parks the cursor at the end of the data. */
export function setViewMode(mode: "replay" | "live"): void {
  const s = useStore.getState();
  if (s.mode === mode) return;
  if (mode === "live") {
    s.setPlaying(false);
    if (s.data) s.setTime(displayRange(s.data.aircraft)[1]);
  }
  s.setMode(mode);
}

export function toggleViewMode(): void {
  setViewMode(useStore.getState().mode === "live" ? "replay" : "live");
}

export function toggleFlat(): void {
  const s = useStore.getState();
  s.setFlat(!s.flat);
}

/** Moves the replay cursor to `ms`, snapped and kept inside the display window. Leaves live mode. */
export function scrubTo(ms: number): void {
  const s = useStore.getState();
  if (!s.data) return;
  const [start, end] = displayRange(s.data.aircraft);
  const snapped = Math.round(ms / SCRUB_STEP_MS) * SCRUB_STEP_MS;
  if (s.mode === "live") s.setMode("replay");
  s.setTime(Math.max(start, Math.min(end, snapped)));
}

/** The M key. `runMission` itself ignores a second call while a mission is running. */
export function startMission(): void {
  // The strip of stops appears with the mission, also after it was closed.
  useStore.getState().setMissionStrip("shown");
  void run("Mission", runMission);
}

// ---------- live space weather ----------

/** The part of GET /api/sun/live that the space weather card shows. */
export interface SunLive {
  kp: number;
  kp_time: string;
  forecast?: SunEvidence["forecast"];
  solar_wind?: SunEvidence["solar_wind"];
}

export type SunLiveStatus = { state: "loading" } | { state: "ready"; sun: SunLive } | { state: "error" };

const SUN_LIVE_URL = "/api/sun/live";
/** The route caches the NOAA replies, so one read a minute is cheap. */
const SUN_LIVE_POLL_MS = 60_000;
const SUN_LIVE_LOADING: SunLiveStatus = { state: "loading" };

let sunLive: SunLiveStatus = SUN_LIVE_LOADING;
let sunLiveTimer: number | null = null;
const sunLiveListeners = new Set<() => void>();

function setSunLive(next: SunLiveStatus): void {
  sunLive = next;
  sunLiveListeners.forEach((listener) => listener());
}

async function pollSunLive(): Promise<void> {
  try {
    const res = await fetch(SUN_LIVE_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`live sun reply ${res.status}`);
    const body = (await res.json()) as Partial<SunLive> | null;
    if (!body || typeof body.kp !== "number" || typeof body.kp_time !== "string") {
      throw new Error("the live sun reply has no Kp");
    }
    setSunLive({
      state: "ready",
      sun: { kp: body.kp, kp_time: body.kp_time, forecast: body.forecast, solar_wind: body.solar_wind },
    });
  } catch {
    // A failed read clears the card and says so there: an old reading is never shown as current.
    setSunLive({ state: "error" });
  }
}

function subscribeSunLive(listener: () => void): () => void {
  sunLiveListeners.add(listener);
  if (sunLiveTimer === null) {
    void pollSunLive();
    sunLiveTimer = window.setInterval(() => void pollSunLive(), SUN_LIVE_POLL_MS);
  }
  return () => {
    sunLiveListeners.delete(listener);
    if (sunLiveListeners.size === 0 && sunLiveTimer !== null) {
      window.clearInterval(sunLiveTimer);
      sunLiveTimer = null;
    }
  };
}

/** The live space weather, read once a minute by one shared poller however many components use it. */
export function useSunLive(): SunLiveStatus {
  return useSyncExternalStore(
    subscribeSunLive,
    () => sunLive,
    () => SUN_LIVE_LOADING,
  );
}
