"use client";

// A drawer for the person presenting: which Creem and Keenable features are in use,
// by their real names, and where each one shows on screen.

import { APP, NOTICE_PAGES, REGIONS } from "@/config/app";
import { RULE } from "@/config/rule";
import { fmtInt, plural } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { SourcesData } from "@/lib/types";
import styles from "./HowItWorks.module.css";

/**
 * The data credit shown at the foot of the screen and in the drawer (spec B1, rule 7).
 * The map credit names Natural Earth because the base map is public/geo/land.json, built from
 * Natural Earth by scripts/build-geo.ts. No OpenStreetMap or CARTO tiles are loaded.
 */
export const DATA_CREDITS =
  "Data: GPSJAM (ADS-B Exchange data), NOAA SWPC, GFZ Potsdam, Keenable. Imagery: NASA Blue Marble (NASA GIBS); Sentinel-2 cloudless by EOX (contains modified Copernicus Sentinel data 2016); City of Helsinki orthophoto (CC BY 4.0). Buildings: © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles. Demonstration. Not for operational use.";

interface Feature {
  name: string;
  what: string;
  where: string;
}

const CREEM: Feature[] = [
  {
    name: "Agent sandbox store",
    what: "The store behind this demo was created through the sandbox API, with no signup.",
    where: "Wallet tab: hover the balance for the account id.",
  },
  {
    name: "Customer credits ledger",
    what: "Creem holds the balance. Each answer is one debit, and its reference is the receipt id.",
    where: "Wallet tab: the balance and the ledger entries.",
  },
  {
    name: "Idempotent debit",
    what: "The request id is the idempotency key. A repeat of the same request is not charged.",
    where: "Log tab: Repeat last request. Answer tab: Repeat request: not charged again.",
  },
  {
    name: "Refusal at zero",
    what: "With too few credits Creem refuses the debit, and the API replies 402 with a pay link.",
    where: "Log tab: the 402 line. Wallet tab: Open Creem checkout, beside the balance.",
  },
  {
    name: "Reversal",
    what: "If an answer fails after the debit, the debit is reversed.",
    where: "Log tab: Fail next answer, a demo switch. Wallet tab, Creem ledger: an entry marked reversal.",
  },
  {
    name: "Checkout in test mode",
    what: `Credits are bought through a Creem test checkout. The pack is ${APP.PACK.name}.`,
    where: "Wallet tab: Buy credits opens the Creem checkout in a new tab.",
  },
  {
    name: "Fleet key with an activation limit",
    what: `The pack includes one fleet key with ${APP.PACK.license_activation_limit} activations, one for each drone.`,
    where: "Wallet tab: the Fleet key row. Add a fourth drone and Creem refuses it.",
  },
  {
    name: "Credits granted by the product",
    what: "The pack carries a credits feature, so Creem adds the credits itself when the checkout is paid.",
    where: "Wallet tab: the ledger entry whose reference starts with order.",
  },
  {
    name: "Signed return address",
    what: "After payment Creem sends the buyer back with a signature, and the server checks it.",
    where: "Log tab: Payment confirmed by Creem.",
  },
  {
    name: "No overdraft under load",
    what: "Six debits of 3 are sent at the same moment against a separate account holding 10. Creem accepts three and refuses three.",
    where: "Log tab: Six at once.",
  },
  {
    name: "Signed webhooks",
    what: "Each event from Creem is checked against its signature before it is stored.",
    where: "Wallet tab: the Creem events feed, shown when a webhook secret is set.",
  },
];

const KEENABLE: Feature[] = [
  {
    name: "Search with published and acquired dates",
    what: "Every result carries the date it was published and the date Keenable first collected it.",
    where: "Answer tab: the Sources row. Map: source pins, each appearing at its collected time.",
  },
  {
    name: "Search as of a past date (query_time)",
    what: "The same search, run as the web stood at a past moment.",
    where: "Wallet tab: Replay on a receipt, knowable then against known now. The backtest line under this list.",
  },
  {
    name: "Fetch of several pages with a schema",
    what: `${NOTICE_PAGES.length} official notice pages are read in one call into typed rows.`,
    where: "Answer tab: the Official notices row. Map: notice rings.",
  },
  {
    name: "Time Machine",
    what: "For an answer about a past moment, the notice pages are read as Keenable had stored them at that moment.",
    where: "Answer tab: the Official notices row of a replay answer.",
  },
  {
    name: "Monitors",
    what: `One monitor for each of the ${REGIONS.length} regions watches for new notices and news.`,
    where: "Wallet tab: the Keenable is watching feed, shown when a Keenable key is set.",
  },
];

/** The rule's numbers, read from config/rule.ts. */
const RULE_LINES: string[] = [
  `A map cell is hot when more than ${Math.round(RULE.HOT_SHARE * 100)}% of its aircraft report poor position accuracy that day. A cell counts from ${RULE.MIN_AIRCRAFT} aircraft.`,
  `Aircraft alarm: hot cells within ${RULE.AREA_RADIUS_KM} km reach the area's ${RULE.BASELINE_DAYS}-day mean plus ${RULE.ALARM_SD} standard deviations, and at least ${RULE.MIN_HOT_CELLS}.`,
  `Official notice: new for ${RULE.NOTICE_NEW_DAYS} days after it takes effect.`,
  `The sun: active at Kp ${RULE.KP_ACTIVE} or above in the previous ${RULE.KP_LOOKBACK_HOURS} hours${RULE.KP_FORECAST_COUNTS ? ", or when NOAA's Geospace model predicts it within the hour" : ""}.`,
  RULE.AURORA_ZONE_MODEL === "kp_oval"
    ? `Aurora zone: the point's magnetic latitude is at or above ${RULE.AURORA_EDGE_AT_KP0} − ${RULE.AURORA_EDGE_PER_KP} × Kp degrees (NOAA's rule for the aurora's edge). A natural risk applies only inside it.`
    : `Aurora zone: at or north of ${RULE.AURORA_ZONE_MIN_LAT}°N. A natural risk applies only inside it.`,
  "Sources are attached as evidence. The verdict comes from the other three.",
];

const KEYS: [string, string][] = [
  ["Space", "play or pause"],
  ["F", "flat map"],
  ["L", "live or replay"],
  ["M", "run the mission"],
  ["?", "open or close this drawer"],
  ["Esc", "close this drawer and the source card"],
];

/** The as-of backtest of the source search: how many searches, and how many returned a page collected later. */
function backtestSentence(st: SourcesData["stats"]): string {
  const searches = `${fmtInt(st.searches)} past-dated ${plural(st.searches, "search", "searches")}.`;
  return st.leaks === 0
    ? `${searches} None returned a page collected after its date.`
    : `${searches} ${fmtInt(st.leaks)} returned a page collected after its date.`;
}

export default function HowItWorks() {
  const open = useStore((s) => s.howOpen);
  const setOpen = useStore((s) => s.setHowOpen);
  const stats = useStore((s) => s.data?.sources.stats);
  if (!open) return null;

  return (
    <aside className={`panel ${styles.drawer}`} role="dialog" aria-label="How this works">
      <header className={styles.head}>
        <div>
          <h2 className={styles.title}>What Creem and Keenable do here</h2>
          <p className={styles.lead}>
            A drone asks one question. The answer costs {APP.PRICE_ANSWER}{" "}
            {APP.PRICE_ANSWER === 1 ? "credit" : "credits"} and comes with dated evidence and a receipt.
          </p>
        </div>
        <button type="button" className="btn btn-bare btn-icon" aria-label="Close" onClick={() => setOpen(false)}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <div className={styles.body}>
        <FeatureList title="Creem" tag="credits, payment, receipts" items={CREEM} />
        <FeatureList title="Keenable" tag="dated sources, official notices" items={KEENABLE} />
        {stats && stats.searches > 0 ? <p className={styles.backtest}>{backtestSentence(stats)}</p> : null}

        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h3 className="label">The rule</h3>
            <span className="panel-tag">fixed in code, no language model</span>
          </div>
          <ul className={styles.plain}>
            {RULE_LINES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h3 className="label">Keys</h3>
          </div>
          <ul className={styles.keys}>
            {KEYS.map(([key, does]) => (
              <li key={key}>
                <span className="key">{key}</span>
                {does}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <footer className={styles.credits}>{DATA_CREDITS}</footer>
    </aside>
  );
}

function FeatureList({ title, tag, items }: { title: string; tag: string; items: Feature[] }) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h3 className="label">{title}</h3>
        <span className="panel-tag">{tag}</span>
      </div>
      <ul className={styles.features}>
        {items.map((f) => (
          <li key={f.name}>
            <div className={styles.featureName}>{f.name}</div>
            <p className={styles.featureWhat}>{f.what}</p>
            <p className={styles.featureWhere}>{f.where}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
