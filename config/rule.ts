// The decision rule's numbers. These are the team's to set.
// Starting values are suggestions; change them here and nowhere else.

export const RULE = {
  /** Nordic and Baltic box used for the map and the whole-box counts (degrees). */
  BOX: { south: 54, north: 71.5, west: 9, east: 33 },

  /** A cell counts only if at least this many aircraft crossed it that day. */
  MIN_AIRCRAFT: 20,

  /** A cell is "hot" when more than this share of its aircraft report poor accuracy. */
  HOT_SHARE: 0.1,

  /** An answer looks at cells whose centre is within this distance of the point. */
  AREA_RADIUS_KM: 250,

  /** Normal level = mean and sd of the area's hot-cell count over this many previous days. */
  BASELINE_DAYS: 20,

  /** Alarm when hot cells >= mean + ALARM_SD * sd, and at least MIN_HOT_CELLS. */
  ALARM_SD: 3,
  MIN_HOT_CELLS: 5,

  /**
   * Some areas have interference every day, so they never rise above their own normal.
   * If at least this fraction of the area's observed cells are hot (and at least MIN_HOT_CELLS),
   * the answer says GPS is unreliable and that this is the usual state there.
   */
  PERSISTENT_HOT_FRACTION: 0.25,

  /** Fewer observed cells than this in the area means coverage is too thin to judge. */
  MIN_CELLS_FOR_COVERAGE: 5,

  /** An official notice counts as NEW for this many days after it takes effect. */
  NOTICE_NEW_DAYS: 7,

  /**
   * The kind of GPS receiver the asker flies with.
   * "precise": centimetre positioning (RTK or PPP), which solar activity can break.
   * "standard": ordinary metre-level GPS, which solar activity moves by about a metre at most.
   * Solar activity alone turns the answer to "no" only for a precise receiver. Interference does for both.
   */
  DEFAULT_RECEIVER: "precise" as "precise" | "standard",

  /** The sun is ACTIVE at this Kp or above (NOAA calls Kp 5 a minor storm). */
  KP_ACTIVE: 5,

  /** Live answers also treat the sun as active when the Geospace model predicts Kp at or above KP_ACTIVE within its forecast window. */
  KP_FORECAST_COUNTS: true,

  /** The sun's level uses the highest Kp in this many hours up to the moment asked about. */
  KP_LOOKBACK_HOURS: 24,

  /**
   * How "in the aurora zone" is decided.
   * "kp_oval": the aurora's edge moves with Kp. A point is in the zone when its geomagnetic latitude
   *   is at or above AURORA_EDGE_AT_KP0 - AURORA_EDGE_PER_KP x Kp (NOAA's rule: 66 - 2 x Kp).
   * "fixed_latitude": a point is in the zone when it is at or north of AURORA_ZONE_MIN_LAT.
   */
  AURORA_ZONE_MODEL: "kp_oval" as "kp_oval" | "fixed_latitude",

  /** kp_oval: geomagnetic latitude of the aurora's edge at Kp 0, and how far it moves south per unit of Kp (degrees). */
  AURORA_EDGE_AT_KP0: 66,
  AURORA_EDGE_PER_KP: 2,

  /** fixed_latitude: natural risk applies only at or north of this geographic latitude. */
  AURORA_ZONE_MIN_LAT: 62,
} as const;

export const RULE_ID = "R1";
