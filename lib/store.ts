"use client";

// One client store shared by the map, the timeline, the cards and the drone console.
// Owned by the main session.
//
// PERFORMANCE RULE: `timeMs` changes on every animation frame during playback.
// React components must NOT select `timeMs`. Select `dayIndex` (changes once a day)
// or subscribe imperatively with `useStore.subscribe` and move things by hand.

import { create } from "zustand";
import type {
  AircraftData,
  ConsoleLine,
  LatLon,
  NoticesData,
  PaymentRequired,
  ReceiptReplay,
  Receiver,
  Source,
  SourcesData,
  SunData,
  TrustAnswer,
  WalletView,
} from "./types";
import { RULE } from "../config/rule";

export interface ClientData {
  aircraft: AircraftData;
  sun: SunData;
  notices: NoticesData;
  sources: SourcesData;
}

export interface PointSel extends LatLon {
  label?: string;
}

export interface UIState {
  data: ClientData | null;
  mode: "replay" | "live";
  /** replay cursor, UTC milliseconds */
  timeMs: number;
  /** index into data.aircraft.days of the calendar day containing timeMs */
  dayIndex: number;
  playing: boolean;
  /** days of replay per second of playback */
  speed: number;
  point: PointSel | null;
  /** the kind of GPS receiver sent with each question: centimetre (RTK) or ordinary */
  receiver: Receiver;
  answer: TrustAnswer | null;
  pending: boolean;
  wallet: WalletView | null;
  payment: PaymentRequired | null;
  receipts: TrustAnswer[];
  replay: ReceiptReplay | null;
  lines: ConsoleLine[];
  flat: boolean;
  selectedSource: Source | null;
  /** camera request; the map consumes it and sets it back to null */
  focus: (LatLon & { zoom?: number }) | null;
  howOpen: boolean;
  /**
   * The strip of mission stops under the top bar. "auto": shown once a stop has a result.
   * "shown": a mission was started in this page session. "hidden": closed until the next mission.
   */
  missionStrip: "auto" | "shown" | "hidden";

  setData: (d: ClientData) => void;
  setMode: (m: "replay" | "live") => void;
  setTime: (ms: number) => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (s: number) => void;
  setPoint: (p: PointSel | null) => void;
  setReceiver: (r: Receiver) => void;
  setAnswer: (a: TrustAnswer | null) => void;
  setPending: (p: boolean) => void;
  setWallet: (w: WalletView | null) => void;
  setPayment: (p: PaymentRequired | null) => void;
  addReceipt: (a: TrustAnswer) => void;
  setReplay: (r: ReceiptReplay | null) => void;
  addLine: (l: Omit<ConsoleLine, "id" | "t"> & { t?: number }) => void;
  clearLines: () => void;
  setFlat: (f: boolean) => void;
  setSelectedSource: (s: Source | null) => void;
  setFocus: (f: (LatLon & { zoom?: number }) | null) => void;
  setHowOpen: (o: boolean) => void;
  setMissionStrip: (m: "auto" | "shown" | "hidden") => void;
}

const DAY_MS = 86400000;

/** Index of the day in `days` that contains the UTC time `ms`, clamped to the file. */
export function dayIndexAt(days: string[], ms: number): number {
  if (days.length === 0) return 0;
  const first = Date.parse(days[0] + "T00:00:00Z");
  const i = Math.floor((ms - first) / DAY_MS);
  return Math.max(0, Math.min(days.length - 1, i));
}

/** UTC ms range of the display window: [start of first display day, end of last day]. */
export function displayRange(a: AircraftData): [number, number] {
  const start = Date.parse(a.days[a.display_start] + "T00:00:00Z");
  const end = Date.parse(a.days[a.days.length - 1] + "T00:00:00Z") + DAY_MS - 1;
  return [start, end];
}

let lineSeq = 0;

export const useStore = create<UIState>((set, get) => ({
  data: null,
  mode: "replay",
  timeMs: Date.parse("2026-11-01T00:00:00Z"),
  dayIndex: 0,
  playing: false,
  speed: 1.6,
  point: null,
  receiver: RULE.DEFAULT_RECEIVER,
  answer: null,
  pending: false,
  wallet: null,
  payment: null,
  receipts: [],
  replay: null,
  lines: [],
  flat: false,
  selectedSource: null,
  focus: null,
  howOpen: false,
  missionStrip: "auto",

  setData: (d) => {
    const [start] = displayRange(d.aircraft);
    set({ data: d, timeMs: start, dayIndex: dayIndexAt(d.aircraft.days, start) });
  },
  setMode: (m) => set({ mode: m }),
  setTime: (ms) => {
    const d = get().data;
    if (!d) {
      set({ timeMs: ms });
      return;
    }
    const idx = dayIndexAt(d.aircraft.days, ms);
    if (idx !== get().dayIndex) set({ timeMs: ms, dayIndex: idx });
    else set({ timeMs: ms });
  },
  setPlaying: (p) => set({ playing: p }),
  setSpeed: (s) => set({ speed: s }),
  setPoint: (p) => set({ point: p }),
  setReceiver: (r) => set({ receiver: r }),
  setAnswer: (a) => set({ answer: a }),
  setPending: (p) => set({ pending: p }),
  setWallet: (w) => set({ wallet: w }),
  setPayment: (p) => set({ payment: p }),
  addReceipt: (a) =>
    set((s) => ({
      receipts: [a, ...s.receipts.filter((r) => r.receipt_id !== a.receipt_id)].slice(0, 20),
    })),
  setReplay: (r) => set({ replay: r }),
  addLine: (l) =>
    set((s) => ({
      lines: [...s.lines, { ...l, id: `l${++lineSeq}`, t: l.t ?? Date.now() }].slice(-200),
    })),
  clearLines: () => set({ lines: [] }),
  setFlat: (f) => set({ flat: f }),
  setSelectedSource: (src) => set({ selectedSource: src }),
  setFocus: (f) => set({ focus: f }),
  setHowOpen: (o) => set({ howOpen: o }),
  setMissionStrip: (m) => set({ missionStrip: m }),
}));
