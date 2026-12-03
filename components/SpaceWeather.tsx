"use client";

// Live space weather as numbers: the Kp index, its one-hour forecast, and the solar wind measured
// at L1. Read from GET /api/sun/live once a minute. A number NOAA did not give is shown as a dash.

import type { ReactNode } from "react";
import { useSunLive } from "@/lib/clientData";
import { fmtClock, fmtNum } from "@/lib/format";
import styles from "./SpaceWeather.module.css";

const DASH = "–";

function num(v: number | undefined, decimals: number): string {
  return typeof v === "number" && Number.isFinite(v) ? fmtNum(v, decimals) : DASH;
}

export default function SpaceWeather() {
  const status = useSunLive();
  const sun = status.state === "ready" ? status.sun : null;
  const wind = sun?.solar_wind;
  const forecast = sun?.forecast;
  const at = wind?.time ?? sun?.kp_time;

  return (
    <section className={styles.root} aria-label="Space weather, live">
      <p className={styles.at} data-state={status.state}>
        {status.state === "loading" ? "Reading" : at ? `Measured ${fmtClock(at)} UTC` : "No reading from NOAA"}
      </p>

      <dl className={styles.grid}>
        <Cell label="Kp now" value={sun ? sun.kp.toFixed(1) : DASH} title="Planetary Kp index, 0 to 9. NOAA SWPC." />
        <Cell
          label="Kp forecast, next hour"
          note="Michigan Geospace model"
          value={forecast ? forecast.kp_max.toFixed(1) : DASH}
          title="NOAA Geospace model: the University of Michigan Space Weather Modeling Framework, a magnetohydrodynamic simulation"
        />
        <Cell label={<>Solar wind speed <i>v</i></>} value={num(wind?.speed_kms, 0)} unit="km/s" title="Solar wind speed" />
        <Cell label={<>Proton density <i>n</i></>} value={num(wind?.density_cm3, 1)} unit="per cm³" title="Proton density" />
        <Cell label={<>Magnetic field <i>B</i></>} value={num(wind?.bt_nt, 1)} unit="nT" title="Strength of the interplanetary magnetic field" />
        <Cell
          label={<>Transverse field <i>B</i><sub>T</sub></>}
          value={num(wind?.b_transverse_nt, 1)}
          unit="nT"
          title="Transverse field, √(By² + Bz²)"
        />
        <Cell
          label={<>Clock angle <i>θ</i></>}
          value={num(wind?.clock_angle_deg, 0)}
          unit="°"
          title="Direction of the transverse field: 0° is north, 180° is south"
        />
        <Cell label={<>Alfvén speed <i>v</i><sub>A</sub></>} value={num(wind?.alfven_kms, 0)} unit="km/s" title="Alfvén speed, from B and n" />
        <Cell label={<>Alfvén Mach number <i>M</i><sub>A</sub></>} value={num(wind?.alfven_mach, 1)} title="Alfvén Mach number, v / vA" />
        <Cell
          label="Flux-opening rate dΦ/dt"
          note="Newell coupling"
          value={num(wind?.flux_opening_rate, 0)}
          title="The Newell coupling function: v^(4/3) × BT^(2/3) × sin^(8/3)(θ/2)"
        />
        <Cell
          wide
          label="This solar wind reaches Earth in"
          value={num(wind?.lead_minutes, 0)}
          unit="minutes"
          title="How long the measured wind takes to travel from the spacecraft to Earth: distance divided by speed"
        />
      </dl>
      <p className={styles.source}>
        Source: NOAA Space Weather Prediction Center, read live. Kp forecast: NOAA Geospace model. Alfvén speed, Mach
        number, clock angle and flux-opening rate are computed here from NOAA&apos;s measurements.
      </p>
    </section>
  );
}

function Cell({
  label,
  value,
  unit,
  note,
  title,
  wide,
}: {
  label: ReactNode;
  value: string;
  unit?: string;
  note?: string;
  title: string;
  wide?: boolean;
}) {
  return (
    <div className={styles.cell} data-wide={wide === true} title={title}>
      <dt>{label}</dt>
      <dd>
        {value}
        {unit && value !== DASH ? <span className={styles.unit}>{unit === "°" ? unit : ` ${unit}`}</span> : null}
      </dd>
      {note ? <div className={styles.note}>{note}</div> : null}
    </div>
  );
}
