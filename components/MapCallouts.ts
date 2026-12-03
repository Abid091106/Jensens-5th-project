// Callout cards pinned to places on the map, each with a thin leader line down to its place.
// Owned by the Map workstream.
//
// Plain DOM, moved by hand. Nothing here goes through React, and nothing runs unless the camera
// or the content has changed. Cards are moved with transforms only, so moving them costs no layout.
// There is no backdrop blur: it is expensive over a WebGL canvas.

import { THEME } from "../config/theme";

// ---------- settings ----------

export const MAX_CALLOUTS = 3;
/** Length of the leader line between the place and the card. */
const LEADER_PX = 54;
/** The leader starts this far from the place, leaving room for the ring drawn there. */
const ANCHOR_GAP_PX = 8;
const ANCHOR_RING_PX = 4;
/** Cards keep this distance from each other. */
const CARD_GAP_PX = 8;
/** When a card cannot be centred over its place, it may slide sideways until this much of it is left over the leader. */
const CARD_OVERHANG_PX = 18;
const CARD_FILL = "rgba(11, 12, 15, 0.8)";
const CARD_HAIRLINE = "rgba(255, 255, 255, 0.16)";
const LEADER_STROKE = "rgba(255, 255, 255, 0.5)";
const SVG_NS = "http://www.w3.org/2000/svg";

// ---------- types ----------

export type CalloutTone = "ok" | "bad" | "notice";

export interface CalloutItem {
  /** changes when the content changes */
  key: string;
  lat: number;
  lon: number;
  tone: CalloutTone;
  /** small capitals line, e.g. "TRUST GPS: NO" */
  kicker: string;
  title: string;
  detail: string;
  /** one button under the text; the card is otherwise not clickable */
  action?: { label: string; run: () => void };
}

/** The part of the map that no page panel covers, in pixels from the map's top-left corner. */
export interface FreeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Longitude and latitude to pixels, or null if the place cannot be shown. */
export type Project = (lon: number, lat: number) => [number, number] | null;

export interface Callouts {
  /** New content. At most MAX_CALLOUTS are kept, in order of importance. */
  setItems(items: CalloutItem[]): void;
  /** Moves every card to its place. A card that would leave the free part of the map, or cover another card, is hidden. */
  place(project: Project, free: FreeRect): void;
  destroy(): void;
}

const TONE_COLOR: Record<CalloutTone, string> = {
  ok: THEME.ok,
  bad: THEME.bad,
  notice: THEME.notice,
};

interface Slot {
  card: HTMLDivElement;
  kicker: HTMLDivElement;
  title: HTMLDivElement;
  detail: HTMLDivElement;
  button: HTMLButtonElement;
  run: (() => void) | null;
  mark: SVGGElement;
  line: SVGLineElement;
  ring: SVGCircleElement;
  item: CalloutItem | null;
  key: string;
  width: number;
  height: number;
  shown: boolean;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function inside(r: Rect, free: FreeRect): boolean {
  return r.left >= free.left && r.right <= free.right && r.top >= free.top && r.bottom <= free.bottom;
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.left < b.right + CARD_GAP_PX &&
    a.right > b.left - CARD_GAP_PX &&
    a.top < b.bottom + CARD_GAP_PX &&
    a.bottom > b.top - CARD_GAP_PX
  );
}

export function createCallouts(container: HTMLElement): Callouts {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, {
    position: "absolute",
    left: "0",
    top: "0",
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  });
  container.appendChild(svg);

  const slots: Slot[] = [];
  for (let i = 0; i < MAX_CALLOUTS; i++) {
    const card = document.createElement("div");
    Object.assign(card.style, {
      position: "absolute",
      left: "0",
      top: "0",
      display: "none",
      padding: "7px 11px 8px",
      background: CARD_FILL,
      border: `1px solid ${CARD_HAIRLINE}`,
      borderRadius: "6px",
      color: THEME.text,
      whiteSpace: "nowrap",
      pointerEvents: "none",
      willChange: "transform",
    });
    const kicker = document.createElement("div");
    Object.assign(kicker.style, {
      fontSize: "10px",
      fontWeight: "600",
      letterSpacing: "0.09em",
      lineHeight: "1.4",
    });
    const title = document.createElement("div");
    Object.assign(title.style, { fontSize: "13px", fontWeight: "600", lineHeight: "1.35" });
    const detail = document.createElement("div");
    Object.assign(detail.style, {
      fontSize: "11px",
      lineHeight: "1.4",
      color: THEME.textDim,
      fontVariantNumeric: "tabular-nums",
    });
    const button = document.createElement("button");
    button.type = "button";
    Object.assign(button.style, {
      display: "none",
      margin: "7px 0 1px",
      padding: "6px 12px",
      background: THEME.ok,
      color: THEME.bg,
      border: "0",
      borderRadius: "4px",
      font: "inherit",
      fontSize: "12px",
      fontWeight: "600",
      lineHeight: "1.3",
      cursor: "pointer",
      // The card lets the pointer through to the map; the button does not.
      pointerEvents: "auto",
    });
    card.append(kicker, title, detail, button);
    container.appendChild(card);

    const mark = document.createElementNS(SVG_NS, "g");
    mark.style.display = "none";
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("stroke", LEADER_STROKE);
    line.setAttribute("stroke-width", "1");
    const ring = document.createElementNS(SVG_NS, "circle");
    ring.setAttribute("r", String(ANCHOR_RING_PX));
    ring.setAttribute("fill", "none");
    ring.setAttribute("stroke-width", "1.25");
    mark.append(line, ring);
    svg.appendChild(mark);

    const slot: Slot = {
      card,
      kicker,
      title,
      detail,
      button,
      run: null,
      mark,
      line,
      ring,
      item: null,
      key: "",
      width: 0,
      height: 0,
      shown: false,
    };
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (slot.shown && slot.run) slot.run();
    });
    slots.push(slot);
  }

  const hide = (s: Slot): void => {
    if (!s.shown) return;
    s.shown = false;
    s.card.style.visibility = "hidden";
    s.mark.style.display = "none";
  };

  const setItems = (items: CalloutItem[]): void => {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const item = i < items.length ? items[i] : null;
      s.item = item;
      if (!item) {
        s.key = "";
        s.run = null;
        s.shown = false;
        s.card.style.display = "none";
        s.mark.style.display = "none";
        continue;
      }
      if (item.key === s.key) continue;
      s.key = item.key;
      // textContent, never innerHTML.
      s.kicker.textContent = item.kicker;
      s.kicker.style.color = TONE_COLOR[item.tone];
      s.title.textContent = item.title;
      s.detail.textContent = item.detail;
      s.detail.style.display = item.detail === "" ? "none" : "block";
      s.run = item.action ? item.action.run : null;
      s.button.textContent = item.action ? item.action.label : "";
      s.button.style.display = item.action ? "block" : "none";
      s.ring.setAttribute("stroke", TONE_COLOR[item.tone]);
      // Laid out but not visible until place() has found room for it.
      s.card.style.display = "block";
      s.card.style.visibility = "hidden";
      s.mark.style.display = "none";
      s.shown = false;
      s.width = s.card.offsetWidth;
      s.height = s.card.offsetHeight;
    }
  };

  const place = (project: Project, free: FreeRect): void => {
    const placed: Rect[] = [];
    for (const s of slots) {
      const item = s.item;
      if (!item || s.width === 0 || s.height === 0) continue;
      const p = project(item.lon, item.lat);
      if (!p || p[0] < free.left || p[0] > free.right || p[1] < free.top || p[1] > free.bottom) {
        hide(s);
        continue;
      }
      const x = Math.round(p[0]);
      const y = Math.round(p[1]);
      const lefts = [x - s.width / 2, x - CARD_OVERHANG_PX, x - s.width + CARD_OVERHANG_PX];
      const tops = [y - ANCHOR_GAP_PX - LEADER_PX - s.height, y + ANCHOR_GAP_PX + LEADER_PX];
      let found: Rect | null = null;
      let above = true;
      for (let t = 0; t < tops.length && !found; t++) {
        for (const l of lefts) {
          const left = Math.round(l);
          const top = Math.round(tops[t]);
          const r: Rect = { left, top, right: left + s.width, bottom: top + s.height };
          if (!inside(r, free)) continue;
          let clear = true;
          for (const other of placed) {
            if (overlaps(r, other)) {
              clear = false;
              break;
            }
          }
          if (clear) {
            found = r;
            above = t === 0;
            break;
          }
        }
      }
      if (!found) {
        hide(s);
        continue;
      }
      placed.push(found);
      s.card.style.transform = `translate3d(${found.left}px, ${found.top}px, 0)`;
      // Half-pixel positions keep a one-pixel line sharp.
      const lx = String(x + 0.5);
      s.line.setAttribute("x1", lx);
      s.line.setAttribute("x2", lx);
      s.line.setAttribute("y1", String(above ? y - ANCHOR_GAP_PX : y + ANCHOR_GAP_PX));
      s.line.setAttribute("y2", String(above ? found.bottom : found.top));
      s.ring.setAttribute("cx", lx);
      s.ring.setAttribute("cy", String(y + 0.5));
      if (!s.shown) {
        s.shown = true;
        s.card.style.visibility = "visible";
        s.mark.style.display = "";
      }
    }
  };

  const destroy = (): void => {
    container.replaceChildren();
  };

  return { setItems, place, destroy };
}
