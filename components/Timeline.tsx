"use client";

// The month at the bottom of the screen: one bar per day of hot cells in the whole box,
// and the sun's Kp beneath.
//
// Performance rule (see lib/store.ts): this component selects `dayIndex`, never `timeMs`.
// The cursor line and its date label are moved by hand from a store subscription.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { HOME_VIEW, REGIONS } from "@/config/app";
import { RULE } from "@/config/rule";
import { areaStatsFrom, boxBaseline } from "@/lib/aircraft-core";
import { BASE_SPEED, SPEED_STEPS, scrubTo, togglePlay } from "@/lib/clientData";
import { DAY_MS, floorHour, fmtDateTime, fmtDay, fmtInt } from "@/lib/format";
import { displayRange, useStore, type ClientData } from "@/lib/store";
import styles from "./Timeline.module.css";

// ---------- settings for this file ----------

/** Region in config/app.ts REGIONS whose first alarm day is eased to during playback. */
const ALARM_REGION_KEY = "stockholm";
/** Map zoom requested when playback reaches the first alarm day. */
const ALARM_FOCUS_ZOOM = 5.6;
/** A longer gap between two frames counts as this much, so a hidden tab does not jump ahead. */
const MAX_FRAME_MS = 100;

/** Chart geometry in px. */
const SUN_ROW_PX = 18;
const TICK_ROW_PX = 20;
const MIN_BAR_PX = 2;
const MIN_TICK_SPACING_PX = 58;
/** A day's Kp is printed in its cell only when the cell is at least this wide. */
const MIN_KP_TEXT_PX = 20;
/** Share of a day's slot taken by its bar. */
const BAR_SLOT_SHARE = 0.68;
/** Scale top as a multiple of the tallest bar, which leaves room for the numbers. */
const Y_HEADROOM = 1.32;
/** Opacity of a quiet day's Kp cell: from the first value at Kp 0 to the second just below KP_ACTIVE. */
const SUN_ALPHA_RANGE = [0.1, 0.55] as const;

// ---------- model ----------

interface DayCell {
  /** index into aircraft.days */
  index: number;
  day: string;
  hot: number;
  /** more hot cells than the box's mean plus ALARM_SD standard deviations of the previous days */
  above: boolean;
  kp: number | null;
}

interface Model {
  t0: number;
  t1: number;
  span: number;
  days: DayCell[];
  yMax: number;
  alarmDay: number | null;
  /** First day after the alarm run on which the anchor region is no longer in alarm. */
  calmDay: number | null;
  anchor: { lat: number; lon: number };
}

function buildModel(data: ClientData): Model {
  const a = data.aircraft;
  const [t0, t1] = displayRange(a);
  const span = t1 - t0 + 1;

  const kpByDay = new Map<string, number>();
  for (const d of data.sun.daily_max) kpByDay.set(d.day, d.kp);

  const days: DayCell[] = [];
  let top = 0;
  for (let i = a.display_start; i < a.days.length; i++) {
    const hot = a.box_hot[i];
    const base = boxBaseline(a, i);
    // boxBaseline reports mean 0 and sd 0 when it has too few previous days: no range for that day.
    const known = base.mean > 0 || base.sd > 0;
    const hi = known ? base.mean + RULE.ALARM_SD * base.sd : null;
    days.push({
      index: i,
      day: a.days[i],
      hot,
      above: hi !== null && hot > hi,
      kp: kpByDay.get(a.days[i]) ?? null,
    });
    top = Math.max(top, hot);
  }
  const yMax = top > 0 ? top * Y_HEADROOM : 1;

  const anchor = REGIONS.find((r) => r.key === ALARM_REGION_KEY);
  if (!anchor) throw new Error(`config/app.ts REGIONS has no region with key "${ALARM_REGION_KEY}"`);

  let alarmDay: number | null = null;
  for (let i = a.display_start; i < a.days.length; i++) {
    if (areaStatsFrom(a, anchor.lat, anchor.lon, i).level === "ALARM") {
      alarmDay = i;
      break;
    }
  }

  let calmDay: number | null = null;
  if (alarmDay !== null) {
    for (let i = alarmDay + 1; i < a.days.length; i++) {
      if (areaStatsFrom(a, anchor.lat, anchor.lon, i).level !== "ALARM") {
        calmDay = i;
        break;
      }
    }
  }

  return {
    t0,
    t1,
    span,
    days,
    yMax,
    alarmDay,
    calmDay,
    anchor: { lat: anchor.lat, lon: anchor.lon },
  };
}

function cursorX(frac: number, width: number): number {
  return Math.max(0, Math.min(width - 1, Math.round(frac * width)));
}

// ---------- component ----------

export default function Timeline() {
  const data = useStore((s) => s.data);
  if (!data) return null;
  return <TimelineBody data={data} />;
}

function TimelineBody({ data }: { data: ClientData }) {
  const model = useMemo(() => buildModel(data), [data]);

  const dayIndex = useStore((s) => s.dayIndex);
  const live = useStore((s) => s.mode === "live");
  const playing = useStore((s) => s.playing);
  const speed = useStore((s) => s.speed);
  const setSpeed = useStore((s) => s.setSpeed);

  const trackRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const cursorLabelRef = useRef<HTMLDivElement>(null);
  const drag = useRef({ active: false, resume: false });

  const [width, setWidth] = useState(0);
  /** index into model.days of the day under the pointer, or null when the pointer is elsewhere */
  const [hover, setHover] = useState<number | null>(null);

  // Width of the plot area.
  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      setWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Cursor line and date label: moved by hand on every store change, no React render.
  useLayoutEffect(() => {
    const line = cursorRef.current;
    const label = cursorLabelRef.current;
    if (!line || !label || width <= 0) return;
    const labelW = label.offsetWidth;
    let lastX = -1;
    let lastText = "";
    const apply = () => {
      const s = useStore.getState();
      const frac = s.mode === "live" ? 1 : (s.timeMs - model.t0) / model.span;
      const x = cursorX(frac, width);
      if (x !== lastX) {
        lastX = x;
        line.style.transform = `translate3d(${x}px,0,0)`;
        const labelX = Math.max(0, Math.min(width - labelW, Math.round(x - labelW / 2)));
        label.style.transform = `translate3d(${labelX}px,0,0)`;
      }
      const text = fmtDateTime(s.playing ? floorHour(s.timeMs) : s.timeMs);
      if (text !== lastText) {
        lastText = text;
        label.textContent = text;
      }
    };
    apply();
    return useStore.subscribe(apply);
  }, [model, width]);

  // Playback: one requestAnimationFrame loop, alive only while `playing` is true.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | null = null;
    const frame = (now: number) => {
      const s = useStore.getState();
      // Paused since this frame was requested: stop here, before the effect cleanup runs.
      if (!s.playing) return;
      if (s.mode === "live") {
        s.setPlaying(false);
        return;
      }
      const dt = last === null ? 0 : Math.min(now - last, MAX_FRAME_MS);
      last = now;
      const dayBefore = s.dayIndex;
      const next = s.timeMs + s.speed * DAY_MS * (dt / 1000);
      const atEnd = next >= model.t1;
      s.setTime(atEnd ? model.t1 : next);
      const dayAfter = useStore.getState().dayIndex;
      if (model.alarmDay !== null && dayBefore < model.alarmDay && dayAfter >= model.alarmDay) {
        s.setFocus({ lat: model.anchor.lat, lon: model.anchor.lon, zoom: ALARM_FOCUS_ZOOM });
      }
      if (model.calmDay !== null && dayBefore < model.calmDay && dayAfter >= model.calmDay) {
        s.setFocus({ lat: HOME_VIEW.lat, lon: HOME_VIEW.lon, zoom: HOME_VIEW.zoom });
      }
      if (atEnd) {
        s.setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, model]);

  // Click or drag to scrub. Playback pauses while the pointer is down.
  const scrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    scrubTo(model.t0 + frac * (model.span - 1));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    drag.current = { active: true, resume: s.playing };
    if (s.playing) s.setPlaying(false);
    e.currentTarget.setPointerCapture(e.pointerId);
    scrub(e);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current.active) scrub(e);
    // the day under the pointer is shown in the readout; the state changes only when the day does
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const count = model.days.length;
    setHover(Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - rect.left) / rect.width) * count))));
  };
  const endDrag = () => {
    if (!drag.current.active) return;
    const resume = drag.current.resume;
    drag.current = { active: false, resume: false };
    if (resume) useStore.getState().setPlaying(true);
  };

  // Geometry for this render. Nothing is drawn in px until the plot has been measured.
  const n = model.days.length;
  const measured = width > 0;
  const slot = measured ? width / n : 0;
  const barW = Math.max(MIN_BAR_PX, Math.round(slot * BAR_SLOT_SHARE));
  const tickStep = measured ? Math.max(1, Math.ceil(MIN_TICK_SPACING_PX / slot)) : 1;
  const cell = hover !== null ? model.days[hover] : model.days[dayIndex - model.days[0].index];

  return (
    <section className={`panel ${styles.root}`} data-live={live} aria-label="Timeline">
      <div className={styles.head}>
        <h2 className={`panel-title ${styles.title}`}>Hot cells per day, Nordics and Baltics</h2>
        <button type="button" className={`btn ${styles.play}`} onClick={togglePlay}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            {playing ? <path d="M1.5 1h2.6v8H1.5zM5.9 1h2.6v8H5.9z" /> : <path d="M2 0.8l7 4.2-7 4.2z" />}
          </svg>
          <span className={styles.playText}>{playing ? "Pause" : "Play"}</span>
          <span className="key">Space</span>
        </button>
        <div className={`seg ${styles.speed}`} role="group" aria-label="Playback speed">
          {SPEED_STEPS.map((step) => (
            <button
              key={step}
              type="button"
              aria-pressed={speed === BASE_SPEED * step}
              title={`Playback at ${step} times the normal speed`}
              onClick={() => setSpeed(BASE_SPEED * step)}
            >
              {step}×
            </button>
          ))}
        </div>
        <p
          className={styles.readout}
          title={`Hot cells in the whole box. A day is above normal when it has more than the mean plus ${RULE.ALARM_SD} standard deviations of the previous ${RULE.BASELINE_DAYS} days.`}
        >
          {live && hover === null ? (
            "Live"
          ) : cell ? (
            <>
              <b>{fmtDay(cell.day)}</b>
              <span className={styles.sep}> · </span>
              <b>{fmtInt(cell.hot)}</b> hot cells
              {cell.above ? <span className={styles.aboveWord}>, above normal</span> : null}
              {cell.kp !== null ? (
                <>
                  <span className={styles.sep}> · </span>
                  Kp <b>{cell.kp.toFixed(1)}</b>
                </>
              ) : null}
            </>
          ) : null}
        </p>
        <span className={styles.legend}>
          <i className={styles.swatch} />
          above normal
        </span>
      </div>

      <div className={styles.chart} style={{ gridTemplateRows: `minmax(0, 1fr) ${SUN_ROW_PX}px ${TICK_ROW_PX}px` }}>
        <div className={`label ${styles.gutterBars}`}>Hot cells</div>
        <div className={`label ${styles.gutterSun}`} title={`Daily maximum Kp. Marked at ${RULE.KP_ACTIVE} and above.`}>
          Sun activity (Kp)
        </div>

        <div className={styles.bars}>
          {measured
            ? model.days.map((c, j) => {
                const left = Math.round(j * slot + (slot - barW) / 2);
                const height = `${(c.hot / model.yMax) * 100}%`;
                const future = !live && c.index > dayIndex;
                return (
                  <Fragment key={c.day}>
                    <div
                      className={styles.bar}
                      data-above={c.above}
                      data-future={future}
                      style={{ left, width: barW, height }}
                    />
                    {c.above ? (
                      <div className={styles.barValue} data-future={future} style={{ left: left + barW / 2, bottom: height }}>
                        {fmtInt(c.hot)}
                      </div>
                    ) : null}
                  </Fragment>
                );
              })
            : null}
        </div>

        <div className={styles.sun}>
          {measured
            ? model.days.map((c, j) => {
                const x0 = Math.round(j * slot);
                const x1 = Math.round((j + 1) * slot);
                const active = c.kp !== null && c.kp >= RULE.KP_ACTIVE;
                const alpha =
                  c.kp === null || active
                    ? undefined
                    : SUN_ALPHA_RANGE[0] + (SUN_ALPHA_RANGE[1] - SUN_ALPHA_RANGE[0]) * Math.min(1, c.kp / RULE.KP_ACTIVE);
                return (
                  <div
                    key={c.day}
                    className={styles.sunCell}
                    data-active={active}
                    data-empty={c.kp === null}
                    style={{ left: x0, width: Math.max(1, x1 - x0 - 1), opacity: alpha }}
                  >
                    {active && c.kp !== null && slot >= MIN_KP_TEXT_PX ? c.kp.toFixed(1) : null}
                  </div>
                );
              })
            : null}
        </div>

        <div className={styles.ticks}>
          {measured
            ? model.days.map((c, j) =>
                j % tickStep === 0 ? (
                  <span key={c.day} className={styles.tick} style={{ left: Math.round((j + 0.5) * slot) }}>
                    {fmtDay(c.day)}
                  </span>
                ) : null,
              )
            : null}
        </div>

        <div
          ref={trackRef}
          className={styles.track}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => setHover(null)}
          onLostPointerCapture={endDrag}
        >
          <div ref={cursorRef} className={styles.cursor} style={{ bottom: TICK_ROW_PX }} />
          <div ref={cursorLabelRef} className={styles.cursorLabel} style={{ height: TICK_ROW_PX - 2 }} />
        </div>
      </div>
    </section>
  );
}
