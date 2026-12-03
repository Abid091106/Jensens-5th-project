"use client";

// The answer the drone paid for. The answer is the hero: one large line and a YES or NO mark.
// Then the three inputs as rows (label left, number right, one dim line), the sources as quoted
// titles, and the receipt as small mono text. Every word and number comes from the TrustAnswer.

import { RULE } from "@/config/rule";
import {
  LEVEL_TEXT,
  VERDICT_TEXT,
  fmtCoord,
  fmtDateTime,
  fmtDateTimeYear,
  fmtDay,
  fmtDuration,
  fmtInt,
  fmtNum,
  plural,
  safeHttpUrl,
} from "@/lib/format";
import { useStore, type PointSel } from "@/lib/store";
import type { Notice, Source, SunEvidence, TrustAnswer } from "@/lib/types";
import styles from "./VerdictCard.module.css";

/** Notices named in the row before the rest are counted. */
const NOTICE_ROWS_SHOWN = 3;
/** Two points are the same place when they differ by less than this many degrees. */
const SAME_POINT_DEG = 1e-3;

type Tone = "warm" | "sun" | "ok";

/** One sentence on where the point sits relative to the aurora, for the model set in config/rule.ts. */
function auroraZoneText(sun: SunEvidence): string {
  if (typeof sun.aurora_edge_lat === "number" && typeof sun.geomagnetic_lat === "number") {
    const here = sun.geomagnetic_lat.toFixed(1);
    const edge = sun.aurora_edge_lat.toFixed(1);
    return sun.in_aurora_zone
      ? `This point is inside the aurora zone: magnetic latitude ${here}°, and the aurora's edge at this Kp is ${edge}°.`
      : `This point is south of the aurora zone: magnetic latitude ${here}°, and the aurora's edge at this Kp is ${edge}°.`;
  }
  return sun.in_aurora_zone
    ? `This point is in the aurora zone, at or north of ${RULE.AURORA_ZONE_MIN_LAT}°N.`
    : `This point is south of the aurora zone, which starts at ${RULE.AURORA_ZONE_MIN_LAT}°N.`;
}

export default function VerdictCard() {
  const answer = useStore((s) => s.answer);
  const pending = useStore((s) => s.pending);
  const point = useStore((s) => s.point);
  const label = answer ? labelFor(answer, point) : null;

  return (
    <section className={styles.root} aria-label="Answer">
      {pending ? (
        <p className={styles.meta} role="status">
          <span className="spinner" aria-hidden="true" />
          Asking{point ? ` about ${point.label ?? fmtCoord(point.lat, point.lon)}` : ""}
        </p>
      ) : answer ? (
        <p className={styles.meta}>
          {label ?? fmtCoord(answer.point.lat, answer.point.lon)}
          <Dot />
          {fmtDateTime(answer.as_of)}
          <Dot />
          {answer.receiver === "standard" ? "ordinary receiver" : "centimetre receiver"}
        </p>
      ) : null}
      <div className={styles.body} data-pending={pending}>
        {answer ? (
          <Answer a={answer} />
        ) : (
          <p className={styles.empty}>{pending ? "Waiting for the answer." : "Click the map, then Ask here."}</p>
        )}
      </div>
    </section>
  );
}

/** Sentences of the summary shown on the tab; the whole of it is in the title. */
const SUMMARY_SENTENCES = 2;

function firstSentences(text: string, count: number): string {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .slice(0, count)
    .join(" ");
}

/** The store's point carries a name; use it only when it is the point this answer is about. */
function labelFor(a: TrustAnswer, point: PointSel | null): string | null {
  if (!point || !point.label) return null;
  const same =
    Math.abs(point.lat - a.point.lat) < SAME_POINT_DEG && Math.abs(point.lon - a.point.lon) < SAME_POINT_DEG;
  return same ? point.label : null;
}

function Answer({ a }: { a: TrustAnswer }) {
  const { aircraft, notices, sun, sources } = a.evidence;
  // Replay answers carry sources from past-dated searches (Keenable Time Machine).
  const sourcesBy = useStore((s) => s.mode) === "replay" ? "Keenable Time Machine" : "Keenable";
  const lowCoverage = a.coverage === "LOW" || aircraft.level === "LOW_COVERAGE";
  const persistent = aircraft.pattern === "PERSISTENT";
  const time = timing(a.timing_ms);
  const first: Notice | undefined = notices.rows[0];
  const moreNotices = notices.rows.length - 1;

  // How far above this area's own normal, in standard deviations. Left out when there is no spread to measure by.
  const sdAbove =
    aircraft.day !== null && aircraft.normal_sd > 0 && aircraft.hot_cells > aircraft.normal_mean
      ? (aircraft.hot_cells - aircraft.normal_mean) / aircraft.normal_sd
      : null;

  const aircraftSd = sdAbove === null ? "" : `${fmtNum(sdAbove, sdAbove >= 10 ? 0 : 1)} standard deviations above normal.`;

  // The short rows carry one value and one clause; the full wording is in each row's title.
  const aircraftTitle =
    aircraft.day === null
      ? "No aircraft data was knowable at this time."
      : [
          `${LEVEL_TEXT[aircraft.level]}. Normal ${fmtNum(aircraft.normal_mean)}, alarm at ${fmtNum(aircraft.alarm_threshold)}, within ${fmtNum(aircraft.radius_km, 0)} km.`,
          aircraftSd,
          `Data for ${fmtDay(aircraft.day)}, knowable from ${fmtDateTime(aircraft.knowable_from)}.`,
          persistent
            ? `${fmtInt(aircraft.hot_cells)} of ${fmtInt(aircraft.cells_with_data)} cells with data are hot, the usual level here.`
            : "",
          lowCoverage
            ? `Coverage is low: ${fmtInt(aircraft.cells_with_data)} ${plural(aircraft.cells_with_data, "cell", "cells")} with data, ${RULE.MIN_CELLS_FOR_COVERAGE} needed.`
            : "",
        ]
          .filter((x) => x !== "")
          .join(" ");
  // Plain words on the row. The standard-deviation figure stays in the hover text.
  const aircraftNote =
    aircraft.day === null
      ? undefined
      : lowCoverage
        ? "few aircraft fly here"
        : persistent
          ? "usual here"
          : `usually ${fmtNum(aircraft.normal_mean)}`;

  const noticesTitle =
    notices.rows.length === 0
      ? "No notice covers this point."
      : notices.rows
          .slice(0, NOTICE_ROWS_SHOWN)
          .map((n) => `${n.id}: from ${fmtDateTimeYear(n.valid_from)}${n.valid_to ? ` to ${fmtDateTimeYear(n.valid_to)}` : ", no end date"}.`)
          .join(" ") + (notices.rows.length > NOTICE_ROWS_SHOWN ? ` And ${notices.rows.length - NOTICE_ROWS_SHOWN} more.` : "");

  const sunTitle = [
    `Kp at ${fmtDateTime(sun.kp_time)}.`,
    auroraZoneText(sun),
    typeof sun.ovation === "number" ? `NOAA aurora map value here: ${fmtNum(sun.ovation, 0)} of 100.` : "",
    sun.forecast ? "Forecast for the next hour: NOAA Geospace model." : "",
  ]
    .filter((x) => x !== "")
    .join(" ");

  const receiptTitle = [
    `Creem transaction ${a.billing.creem_transaction_id || "not reported"}.`,
    `Balance after: ${a.billing.balance_after === null ? "not reported" : fmtInt(a.billing.balance_after)}.`,
    time ? `Time: ${time.total ?? time.parts}${time.total && time.parts ? ` (${time.parts})` : ""}.` : "",
    `Rule ${a.rule.id}.`,
  ]
    .filter((x) => x !== "")
    .join(" ");

  return (
    <>
      <div className={styles.hero}>
        <span className={styles.mark} data-yes={a.trust_gps} title="Can the drone trust its GPS here, at this moment">
          {a.trust_gps ? "YES" : "NO"}
        </span>
        <h3 className={styles.verdict}>{VERDICT_TEXT[a.verdict]}</h3>
      </div>
      <p className={styles.summary} title={a.summary}>
        {firstSentences(a.summary, SUMMARY_SENTENCES)}
      </p>

      <div className={styles.rows}>
        <Row
          label="Aircraft"
          title={aircraftTitle}
          tone={aircraft.level === "ALARM" || persistent ? "warm" : aircraft.level === "NORMAL" && aircraft.day !== null ? "ok" : undefined}
          value={aircraft.day === null ? "No data" : fmtInt(aircraft.hot_cells)}
          unit={aircraft.day === null ? undefined : `${plural(aircraft.hot_cells, "cell", "cells")} with GPS problems`}
          note={aircraftNote}
        />
        <Row
          label="Official warning"
          by="Keenable"
          title={noticesTitle}
          tone={notices.level === "NEW" ? "warm" : notices.level === "NONE" ? "ok" : undefined}
          value={first ? first.id : "None"}
          href={first ? safeHttpUrl(first.source_url) : null}
          unit={first ? (notices.level === "NEW" ? "new" : "long-running") : undefined}
          note={moreNotices > 0 ? `+${moreNotices} more` : undefined}
        />
        <Row
          label="Sun"
          title={sunTitle}
          tone={sun.level === "ACTIVE" ? "sun" : "ok"}
          value={sun.level === "ACTIVE" ? "Storm" : "Calm"}
          unit={`Kp ${sun.kp.toFixed(1)}`}
          note={sun.forecast ? `forecast ${sun.forecast.kp_max.toFixed(1)}` : undefined}
        />
        {sources.length > 0 ? (
          <details className="disc" title="Found with Keenable search. Attached as evidence.">
            <summary>
              <span className={styles.rowLabel}>
                <span className={styles.status} />
                Sources
                <span className="by">{sourcesBy}</span>
              </span>
              <span className={styles.num}>{fmtInt(sources.length)}</span>
            </summary>
            <ul className={styles.sources}>
              {sources.map((s, i) => (
                <SourceLine key={`${s.url}-${i}`} s={s} />
              ))}
            </ul>
          </details>
        ) : (
          <Row label="Sources" by={sourcesBy} title="No source had been collected for this area by this time." value="0" />
        )}
      </div>
      <p className={styles.receipt} title={receiptTitle}>
        Receipt {a.receipt_id}
        <Dot />
        {fmtInt(a.billing.credits_charged)} {plural(a.billing.credits_charged, "credit", "credits")}
      </p>
      {a.billing.idempotent_replay ? <p className={styles.repeat}>Repeat request: not charged again</p> : null}
    </>
  );
}

/** One piece of evidence on one line: label left, one value and at most one short clause right. */
function Row({
  label,
  title,
  value,
  prefix,
  unit,
  note,
  tone,
  href,
  by,
}: {
  label: string;
  by?: string;
  title: string;
  value: string;
  prefix?: string;
  unit?: string;
  note?: string;
  tone?: Tone;
  href?: string | null;
}) {
  return (
    <div className={styles.row} title={title}>
      <span className={styles.rowLabel}>
        <span className={styles.status} data-tone={tone} />
        {label}
        {by ? <span className="by">{by}</span> : null}
      </span>
      <span className={styles.rowValue}>
        {prefix ? <span className={styles.unit}>{prefix} </span> : null}
        <span className={styles.num} data-tone={tone === "ok" ? undefined : tone}>
          {href ? (
            <a className="link" href={href} target="_blank" rel="noopener noreferrer">
              {value}
            </a>
          ) : (
            value
          )}
        </span>
        {unit ? <span className={styles.unit}> {unit}</span> : null}
        {note ? (
          <span className={styles.note}>
            <Dot />
            {note}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function Dot() {
  return <span className={styles.dot}> · </span>;
}

/** A third-party title is shown only as a quoted title, with where and when it was found. */
function SourceLine({ s }: { s: Source }) {
  const url = safeHttpUrl(s.url);
  return (
    <li>
      {url ? (
        <a className="link" href={url} target="_blank" rel="noopener noreferrer">
          “{s.title}”
        </a>
      ) : (
        <span>“{s.title}”</span>
      )}
      <p className={styles.sourceSub}>
        {s.domain}
        <Dot />
        {s.published_at ? `published ${fmtDateTimeYear(s.published_at)}` : "published date not given"}
        <Dot />
        collected by Keenable {fmtDateTimeYear(s.acquired_at)}
      </p>
    </li>
  );
}

/** "total" is the whole request; any other keys are its parts. */
function timing(t: Record<string, number> | undefined): { total: string | null; parts: string } | null {
  if (!t) return null;
  const entries = Object.entries(t).filter(([, v]) => typeof v === "number" && Number.isFinite(v));
  if (entries.length === 0) return null;
  const total = entries.find(([k]) => k === "total");
  const parts = entries
    .filter(([k]) => k !== "total")
    .map(([k, v]) => `${k.replace(/_/g, " ")} ${fmtDuration(v)}`)
    .join(", ");
  return { total: total ? fmtDuration(total[1]) : null, parts };
}
