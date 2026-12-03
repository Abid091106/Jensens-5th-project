// Shared contracts. Written during scaffold. Only the main session changes this file.
// Every workstream codes against these shapes.

export type AircraftLevel = "ALARM" | "NORMAL" | "LOW_COVERAGE";
export type NoticeLevel = "NEW" | "STANDING" | "NONE";
export type SunLevel = "ACTIVE" | "QUIET";
export type Verdict =
  | "INTERFERENCE_NOT_NATURAL"
  | "INTERFERENCE_CAUSE_UNCERTAIN"
  | "NATURAL_RISK"
  | "NO_KNOWN_ISSUE";

export interface LatLon {
  lat: number;
  lon: number;
}

// ---------- data files (all under public/data, read by client and server) ----------

/** public/data/aircraft.json — written by scripts/build-aircraft.ts */
export interface AircraftData {
  generated_at: string;
  source: string; // "GPSJAM (gpsjam.org), daily H3 resolution-4 files"
  box: { south: number; north: number; west: number; east: number };
  /** every day in the file, ascending, "YYYY-MM-DD"; includes the baseline lead-in */
  days: string[];
  /** index in `days` of the first day shown on the timeline */
  display_start: number;
  /** per day: ISO time the day's file was published (HTTP Last-Modified). The day is knowable from then. */
  knowable_from: string[];
  /** stable order: every hex in the box that has data on any day */
  hexes: { id: string; lat: number; lon: number }[];
  /** [dayIndex][hexIndex] counts of aircraft with good / poor navigation accuracy */
  good: number[][];
  bad: number[][];
  /** per day: hot cells in the whole box, and cells with at least MIN_AIRCRAFT */
  box_hot: number[];
  box_observed: number[];
}

/** public/data/sun.json — written by scripts/fetch-sun.ts */
export interface SunData {
  generated_at: string;
  source: string; // "GFZ Potsdam Kp nowcast"
  kp3h: { t: string; kp: number }[]; // t = start of the 3-hour interval, ISO UTC
  daily_max: { day: string; kp: number }[];
}

/** One official notice (NOTAM) about GNSS interference. */
export interface Notice {
  id: string; // e.g. "A1362/26"
  country: string; // "Sweden", "Finland", ...
  /** when it took effect; used as the issue time */
  valid_from: string; // ISO UTC
  valid_to: string | null; // ISO UTC
  text: string;
  /** present when the notice gives a position and radius */
  lat?: number;
  lon?: number;
  radius_km?: number;
  /** [west, south, east, north]; used when the notice covers a whole airspace */
  bbox?: [number, number, number, number];
  source_url: string;
}

/** public/data/notices.json — written by scripts/fetch-notices.ts */
export interface NoticesData {
  fetched_at: string;
  pages: { url: string; country: string; ok: boolean; error?: string }[];
  notices: Notice[];
}

export interface Source {
  url: string;
  title: string;
  domain: string;
  snippet?: string;
  published_at: string | null;
  /** when Keenable first collected the page: the proof of when it was knowable */
  acquired_at: string;
  kind: "news" | "social" | "official" | "other";
  /** key of a region in config/app.ts REGIONS */
  region: string;
  lat: number;
  lon: number;
}

/** public/data/sources.json — written by scripts/build-replay.ts */
export interface SourcesData {
  stats: {
    generated_at: string;
    keyed: boolean;
    days: number;
    queries: number;
    searches: number;
    seconds: number;
    leaks: number;
    first_post_at: string | null;
    first_news_at: string | null;
  };
  sources: Source[];
}

// ---------- evidence returned by the libs ----------

export interface AircraftEvidence {
  level: AircraftLevel;
  /** the day of data used, "YYYY-MM-DD", or null when none was knowable */
  day: string | null;
  knowable_from: string | null;
  hot_cells: number;
  cells_with_data: number;
  normal_mean: number;
  normal_sd: number;
  /** hot_cells must reach this to alarm */
  alarm_threshold: number;
  radius_km: number;
  source: string;
  /**
   * Set by the rule, not by the data layer.
   * NEW: above this area's own normal. PERSISTENT: at its usual level, and that level is high. NONE: neither.
   */
  pattern?: "NEW" | "PERSISTENT" | "NONE";
}

export interface NoticeEvidence {
  level: NoticeLevel;
  rows: Notice[];
  fetched_at: string;
  source: string; // "Official notice pages read with Keenable fetch"
}

export interface SunEvidence {
  level: SunLevel;
  kp: number;
  kp_time: string;
  in_aurora_zone: boolean;
  /** the point's geomagnetic latitude in degrees (centred dipole, IGRF-14 pole). Absent on older receipts. */
  geomagnetic_lat?: number;
  /** kp_oval model only: geomagnetic latitude of the aurora's edge for the Kp used (66 - 2 x Kp) */
  aurora_edge_lat?: number;
  /** live mode only: NOAA aurora map value at the point, 0-100 */
  ovation?: number;
  /**
   * live mode only: Kp predicted for the coming hour by NOAA's Geospace model
   * (the University of Michigan's Space Weather Modeling Framework, a magnetohydrodynamic simulation).
   */
  forecast?: { kp_max: number; at: string; until: string; source: string };
  /** live mode only: the solar wind measured at the L1 point, about 1.5 million km towards the sun. */
  solar_wind?: {
    time: string;
    speed_kms: number;
    density_cm3: number;
    /** total strength of the interplanetary magnetic field, nT */
    bt_nt: number;
    /** north-south component (GSM), nT. Negative = southward, the direction that lets energy in. */
    bz_nt: number;
    /** dawn-dusk component (GSM), nT */
    by_nt: number;
    /** transverse field sqrt(By^2 + Bz^2), nT */
    b_transverse_nt: number;
    /** clock angle atan2(By, Bz) in degrees: 0 = north, 180 = south */
    clock_angle_deg: number;
    /**
     * Newell et al. (2007) coupling function v^(4/3) x B_T^(2/3) x sin^(8/3)(clock / 2), v in km/s, B_T in nT.
     * It tracks the rate at which magnetic flux is opened at Earth's magnetopause. Shown, not used by the rule.
     */
    flux_opening_rate: number;
    /** Alfven speed B / sqrt(mu0 * n * m_p), computed here from bt_nt and density_cm3 */
    alfven_kms: number;
    /** speed_kms / alfven_kms */
    alfven_mach: number;
    /** minutes for the measured wind to travel from L1 to Earth: 1.5e6 km / speed */
    lead_minutes: number;
    source: string;
  };
  source: string;
}

// ---------- the paid answer ----------

/** The kind of GPS receiver the asker uses: centimetre positioning (RTK or PPP) or ordinary metre-level GPS. */
export type Receiver = "precise" | "standard";

export interface TrustAnswer {
  receipt_id: string;
  request_id: string;
  asked_at: string; // when the request arrived
  as_of: string; // the moment the answer describes
  mode: "live" | "replay";
  point: LatLon;
  /** absent on receipts written before the receiver setting existed; those were answered as "precise" */
  receiver?: Receiver;
  trust_gps: boolean;
  verdict: Verdict;
  summary: string;
  evidence: {
    aircraft: AircraftEvidence;
    notices: NoticeEvidence;
    sun: SunEvidence;
    sources: Source[];
  };
  coverage: "OK" | "LOW";
  rule: { id: string; thresholds: Record<string, number> };
  billing: {
    credits_charged: number;
    balance_after: number | null;
    creem_transaction_id: string;
    idempotent_replay: boolean;
  };
  timing_ms?: Record<string, number>;
}

export interface PaymentRequired {
  error: "insufficient_credits";
  balance: number;
  checkout_url: string;
  checkout_id: string;
  message: string;
}

export interface AnswerFailed {
  error: "answer_failed";
  refunded: boolean;
  reversal_id: string | null;
  message: string;
}

export interface ReceiptReplay {
  receipt_id: string;
  replayed_at: string;
  query_time: string;
  knowable_then: Source[];
  known_now: Source[];
  billing: TrustAnswer["billing"];
}

// ---------- Creem ----------

export interface LedgerEntry {
  id: string;
  transaction_id: string;
  side: "credit" | "debit";
  amount: number;
  reference?: string;
  created_at?: string;
  /** set when this entry reverses another transaction */
  reversal_of?: string | null;
}

export type DebitResult =
  | { ok: true; transactionId: string; replay: boolean }
  | {
      ok: false;
      code: "insufficient_balance" | "idempotency_key_mismatch" | "other";
      status: number;
      message: string;
    };

export interface WalletView {
  balance: number;
  account_id: string;
  entries: LedgerEntry[];
  fetched_at: string;
  /** when scripts/demo-reset.ts last ran; the wallet card lists entries made after it */
  run_started_at?: string | null;
}

// ---------- UI ----------

export interface ConsoleLine {
  id: string;
  t: number; // ms epoch
  kind: "request" | "response" | "note" | "error" | "pay";
  text: string;
  detail?: string;
  status?: number;
}
