// App settings. Prices are placeholders, to be set after the MVP.

export const APP = {
  PRODUCT_NAME: "Interferon",
  QUESTION: "Can I trust my GPS here, right now?",

  /** First day shown on the timeline, and first day downloaded (baseline lead-in). */
  DISPLAY_START: "2026-11-01",
  DOWNLOAD_START: "2026-10-12",

  /** Credits. */
  PRICE_ANSWER: 1,
  PRICE_REPLAY: 5,
  TRIAL_CREDITS: 3,
  PACK: {
    name: "1,000 answers",
    description: "1,000 GPS trust answers and one fleet license key",
    credits: 1000,
    /** placeholder price in cents; not decided */
    price_cents: 1000,
    currency: "EUR",
    license_activation_limit: 3,
  },

  /** The demo customer. Not a real person. */
  FLEET_ID: "fleet_demo_01",
  FLEET_EMAIL: "fleet-demo-01@example.com",
  FLEET_NAME: "Demo Fleet 01",
  DEMO_FLEET_KEY: "demo-fleet-key",

  /** Caches. */
  NOTICE_REFRESH_MINUTES: 60,
  SOURCES_CACHE_MINUTES: 10,
  SUN_CACHE_MINUTES: 5,

  /** Header sent on keyless Keenable calls. Generic on purpose. */
  KEENABLE_TITLE: "gps-trust-demo",
  KEENABLE_MAX_PER_SECOND: 8,
} as const;

/** Places used for source pins, monitors and the mission. bbox = [west, south, east, north]. */
export const REGIONS = [
  { key: "stockholm", name: "Stockholm and Arlanda", lat: 59.65, lon: 17.94, bbox: [15.5, 58.5, 19.5, 60.8] },
  { key: "aland", name: "Åland", lat: 60.12, lon: 19.9, bbox: [19.0, 59.7, 21.4, 60.7] },
  { key: "gotland", name: "Gotland", lat: 57.5, lon: 18.5, bbox: [17.5, 56.8, 19.6, 58.1] },
  { key: "gulf_of_finland", name: "Helsinki and the Gulf of Finland", lat: 60.17, lon: 24.94, bbox: [22.0, 59.3, 28.5, 60.9] },
  { key: "estonia", name: "Tallinn and Estonia", lat: 59.44, lon: 24.75, bbox: [21.5, 57.5, 28.3, 59.8] },
  { key: "baltic_south", name: "Southern Baltic", lat: 55.6, lon: 18.5, bbox: [12.0, 54.0, 22.0, 57.0] },
  { key: "lapland", name: "Lapland and Rovaniemi", lat: 66.5, lon: 25.73, bbox: [20.0, 65.0, 31.0, 70.5] },
] as const;

/**
 * Official notice pages (one Keenable fetch reads them all). bbox covers the country's airspace roughly.
 * Norway is left out: a box around Norway also covers most of Sweden and Finland, so a notice
 * without a position would be shown in the wrong country.
 */
export const NOTICE_PAGES = [
  { country: "Finland", url: "https://www.ais.fi/bulletins/efinen.htm", bbox: [19.0, 59.5, 31.6, 70.1] },
  { country: "Sweden", url: "https://www.ais.fi/bulletins/esaavfrs.htm", bbox: [10.9, 55.2, 24.2, 69.1] },
  { country: "Estonia", url: "https://www.ais.fi/bulletins/eettvfr.htm", bbox: [21.5, 57.5, 28.3, 59.8] },
  { country: "Latvia", url: "https://www.ais.fi/bulletins/evrrvfr.htm", bbox: [20.9, 55.6, 28.3, 58.1] },
  { country: "Lithuania", url: "https://www.ais.fi/bulletins/eyvlvfr.htm", bbox: [20.9, 53.9, 26.9, 56.5] },
] as const;

/** Searches used for the backtest and for live sources. */
export const SEARCH_QUERIES = [
  "GPS interference Baltic Sea aircraft",
  "GNSS jamming Stockholm Arlanda flights",
  "GPS interference Helsinki Gulf of Finland",
  "GPS interference Åland Gotland",
  "GPS-störningar Arlanda Stockholm",
  "GPS-häirintä Suomi lentoliikenne",
  "GPS-häired Eesti lennuliiklus",
  "NOTAM GNSS interference Sweden Finland",
] as const;

/** A result is kept only if its title or snippet contains one of these (lower case). */
export const SOURCE_KEYWORDS = [
  "gps", "gnss", "jamming", "spoofing", "interference", "störning", "störningar",
  "häirintä", "häiriö", "häired", "segaja", "navigation",
] as const;

/** The scripted drone mission: waypoints with the moment each question is asked (UTC). */
export const MISSION = [
  // Four stops, four kinds of answer: clear, new interference, solar storm, usual interference.
  { label: "Uppsala survey site", lat: 59.9, lon: 17.6, at: "2026-11-10T09:00:00Z" },
  { label: "Mariehamn, Åland", lat: 60.1, lon: 19.94, at: "2026-11-22T14:00:00Z" },
  { label: "Rovaniemi, Lapland", lat: 66.5, lon: 25.73, at: "2026-11-07T22:00:00Z" },
  { label: "Porvoo, east of Helsinki", lat: 60.39, lon: 25.66, at: "2026-11-23T09:00:00Z" },
] as const;

/** How the demo mission moves the camera and how long it waits. */
/** The whole-region view the map opens on, and returns to in replay once an alarm has passed. */
export const HOME_VIEW = { lat: 61.5, lon: 20, zoom: 4.3 } as const;

export const MISSION_VIEW = {
  /** Map zoom at each stop: a small move in from the opening view, so the columns keep their height. */
  ZOOM: 5.2,
  /** Wait for the camera to reach the stop before the question is sent. */
  GLIDE_MS: 900,
  /** Pause on each answer before the next stop. Run mission (or M) again moves on at once. */
  DWELL_MS: 3500,
} as const;

/** City labels on the map. */
export const CITIES = [
  { name: "Stockholm", lat: 59.33, lon: 18.07 },
  { name: "Helsinki", lat: 60.17, lon: 24.94 },
  { name: "Tallinn", lat: 59.44, lon: 24.75 },
  { name: "Mariehamn", lat: 60.1, lon: 19.94 },
  { name: "Visby", lat: 57.64, lon: 18.3 },
  { name: "Riga", lat: 56.95, lon: 24.11 },
  { name: "Oslo", lat: 59.91, lon: 10.75 },
  { name: "Copenhagen", lat: 55.68, lon: 12.57 },
  { name: "Gdańsk", lat: 54.35, lon: 18.65 },
  { name: "Turku", lat: 60.45, lon: 22.27 },
  { name: "Oulu", lat: 65.01, lon: 25.47 },
  { name: "Rovaniemi", lat: 66.5, lon: 25.73 },
  { name: "Tromsø", lat: 69.65, lon: 18.96 },
  { name: "Umeå", lat: 63.83, lon: 20.26 },
] as const;
