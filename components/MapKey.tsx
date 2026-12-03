// The map's key: what an orange cell and a yellow cell mean. Not interactive: the pointer passes
// through it to the map. The two numbers come from config/rule.ts.

import { RULE } from "@/config/rule";
import { fmtNum } from "@/lib/format";
import styles from "./MapKey.module.css";

const PERCENT = 100;

export default function MapKey() {
  return (
    <ul className={styles.root} aria-label="Map key">
      <li>
        <i className={styles.hex} data-tone="warm" />
        Over {fmtNum(RULE.HOT_SHARE * PERCENT, 0)}% of aircraft reported poor GPS
      </li>
      <li>
        <i className={styles.hex} data-tone="sun" />
        Solar storm zone, Kp {RULE.KP_ACTIVE} or more
      </li>
    </ul>
  );
}
