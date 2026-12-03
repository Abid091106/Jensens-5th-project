"use client";

// The map. Owned by the Map workstream.
//
// One deck.gl Deck instance, created in an effect and driven by hand from the store.
// There is no React state here: after the first paint this component never renders again.
// The base map is a local GeoJSON file drawn by deck.gl, so no tiles are fetched.
//
// The page must load this file with dynamic(..., { ssr: false }). The component fills its
// parent, which has to be a positioned element (position: relative, absolute or fixed).

import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { Deck, FlyToInterpolator, LinearInterpolator, MapView as DeckMapView } from "@deck.gl/core";
import type { Layer, MapViewState, PickingInfo } from "@deck.gl/core";

import { MISSION_VIEW } from "../config/app";
import { RULE } from "../config/rule";
import { THEME } from "../config/theme";
import { isObserved } from "../lib/aircraft-core";
import { askHere } from "../lib/drone";
import { VERDICT_TEXT, fmtCoord } from "../lib/format";
import { clamp, hexToRgb, isFiniteNumber, roundTo } from "../lib/geoMath";
import {
  CELL_HOT,
  CLOSE_ZOOM,
  LAYER_ID,
  PULSE_MS,
  createLighting,
  createSceneBuilder,
  dayLook,
  newestNoticeInForce,
  parseAurora,
  prepareLand,
  sceneDay,
} from "../lib/mapLayers";
import type { AuroraPoint, LandData, MapScene, Pin } from "../lib/mapLayers";
import { useStore } from "../lib/store";
import type { PointSel } from "../lib/store";
import type { LatLon, Notice, TrustAnswer } from "../lib/types";
import { createCallouts } from "./MapCallouts";
import type { CalloutItem } from "./MapCallouts";

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Where the camera starts. */
const START = { longitude: 20, latitude: 61.5, zoom: 4.3, pitch: 50, bearing: -12 };
const MIN_ZOOM = 3.2;
/** Closest zoom: streets and single buildings. Close-range ground and buildings load on demand (lib/mapLayers.ts). */
const MAX_ZOOM = 16;
/** The layer list hears about the zoom in steps of this size, so a tiny camera move rebuilds nothing. */
const SCENE_ZOOM_STEP = 0.05;
/**
 * When a labelled point is asked about (a mission waypoint, a console request), the camera moves
 * to this zoom: the 250 km area the answer counts, and every cell in it, fill the view. Closer in,
 * the cells that explain the answer left the screen.
 * A point clicked on the map has no label and does not move the camera.
 */
const ASK_END_ZOOM = MISSION_VIEW.ZOOM;
const ASK_FLY_MS = 1400;
const MAX_PITCH = 60;
const FLAT_PITCH = 0;
/**
 * The camera centre stays within the aircraft data box plus this margin, in degrees,
 * so a stray drag cannot leave the presenter looking at empty sea.
 */
const CENTER_MARGIN_DEG = 5;
const CENTER_BOX = {
  west: RULE.BOX.west - CENTER_MARGIN_DEG,
  east: RULE.BOX.east + CENTER_MARGIN_DEG,
  south: RULE.BOX.south - CENTER_MARGIN_DEG,
  north: RULE.BOX.north + CENTER_MARGIN_DEG,
};
/** Camera moves: flying to a place, and tilting when flat mode is switched. */
const FLY_MS = 1800;
const FLY_CURVE = 1.3;
const TILT_MS = 700;
/** How long a pan keeps gliding after release. */
const INERTIA_MS = 280;
/**
 * Render resolution cap, in device pixels per CSS pixel. A 2x laptop screen would otherwise draw
 * four times the pixels of a projector (3072 x 1728 for a 1536 x 864 window) for little visible gain.
 */
const MAX_DEVICE_PIXELS = 1.5;
/**
 * Columns have their full height at this zoom and further out. Closer in they are scaled down so
 * they grow on screen much more slowly than the map does, and the coast and city names stay readable.
 */
const COLUMN_FULL_HEIGHT_ZOOM = START.zoom;
/** 1 holds the on-screen height constant when zooming in. 0 lets columns grow with the map. */
const COLUMN_ZOOM_COMPENSATION = 0.8;
/**
 * From this zoom the columns also sink, reaching the ground exactly where the cells become a flat
 * tint (CLOSE_ZOOM in lib/mapLayers.ts), so nothing pops at that switch.
 */
const COLUMN_SINK_FROM_ZOOM = 7.5;
/** The scale moves in steps of this much zoom, so a resting camera never rebuilds the layer. */
const COLUMN_SCALE_ZOOM_STEP = 0.02;
/** Pixels around the pointer that count as a hit, so small pins are easy to reach. */
const PICK_RADIUS_PX = 4;
/** Clicked points are rounded to this many decimals (about 100 m). */
const POINT_DECIMALS = 3;
/** Web Mercator has no poles. */
const MAX_POINT_LAT = 85;
const VIEW_ID = "map";

/**
 * The page floats panels over the map: a column on the right and the timeline along the bottom.
 * The camera is centred in the part of the map that stays uncovered, so the start view and every
 * flight land in the middle of what the audience can see. The covered strips are measured from the
 * page itself (see measureInsets), so this follows the layout without sharing any CSS with it.
 */
const FIT_CAMERA_TO_PANELS = true;
/** Rows (share of the height) scanned for the right-hand column; columns (share of the free width) scanned for the bottom strip. */
const INSET_ROWS = [0.25, 0.4, 0.55];
const INSET_COLUMNS = [0.12, 0.3, 0.48];
/** Scanning starts this far across (or down) the map and moves outward in steps of this many pixels. */
const INSET_SCAN_FROM = 0.5;
const INSET_STEP_PX = 6;
/** A strip is never taken to cover more than this share of the map. */
const INSET_MAX_SHARE = 0.6;
/** A change smaller than this is ignored, so the camera does not twitch. */
const INSET_TOLERANCE_PX = 12;
/** Below this size the map is not laid out yet. */
const INSET_MIN_SIZE_PX = 240;
/** The header strip at the top is looked for in this share of the height. */
const INSET_TOP_SHARE = 0.4;
/**
 * Callout cards never enter these strips, whatever was measured: the bar and strip along the top and
 * the column on the right.
 */
const CALLOUT_MIN_TOP_PX = 120;
const CALLOUT_MIN_RIGHT_PX = 420;
/** A clicked point and an answer closer together than this, in degrees, are the same place. */
const SAME_PLACE_DEG = 0.002;
const ASK_LABEL = "Ask here \u00b7 1 credit";
const ASKING_TEXT = "Asking\u2026";
/** Callout cards keep this distance from the panels and from the edge of the map. */
const CALLOUT_MARGIN_PX = 12;
/** The panels are measured again this long after a resize or after the timeline appears. */
const INSET_SETTLE_MS = [60, 400];
const LAND_URL = "/geo/land.json";
const AURORA_URL = "/api/sun/live";

// Hover text
const TIP_OFFSET_PX = 14;
const TIP_MARGIN_PX = 8;
const TIP_MAX_WIDTH_PX = 440;
const TITLE_MAX_CHARS = 110;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const BG = hexToRgb(THEME.bg);
const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const CONTROLLER = {
  dragPan: true,
  dragRotate: true,
  // Direct zoom: the picture follows the wheel or trackpad with no added delay.
  scrollZoom: true,
  touchZoom: true,
  doubleClickZoom: false,
  // The page owns the keyboard (play, flat mode).
  keyboard: false,
  inertia: INERTIA_MS,
};

const rootStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  overflow: "hidden",
  background: THEME.bg,
  userSelect: "none",
};
const hostStyle: CSSProperties = { position: "absolute", inset: 0 };
const tipStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  zIndex: 2,
  display: "none",
  pointerEvents: "none",
  maxWidth: TIP_MAX_WIDTH_PX,
  padding: "7px 10px",
  background: THEME.panel,
  border: `1px solid ${THEME.panelBorder}`,
  borderRadius: 3,
  color: THEME.text,
  fontSize: 12,
  lineHeight: 1.45,
  fontVariantNumeric: "tabular-nums",
  willChange: "transform",
};
const calloutStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1,
  overflow: "hidden",
  pointerEvents: "none",
};
const noteStyle: CSSProperties = {
  position: "absolute",
  left: 12,
  bottom: 12,
  zIndex: 1,
  display: "none",
  pointerEvents: "none",
  color: THEME.textDim,
  fontSize: 12,
};

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** "2026-11-22" to "22 Nov 2026". Anything else is returned as it is. */
function formatDay(day: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  if (!m) return day ?? "";
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : (day ?? "");
}

/** "23 Nov, 10:29 UTC" */
function formatUtc(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "time not given";
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

function shorten(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * The callout cards: the last answer at the place it was asked about, then the newest official
 * notice in force. Plain facts taken from the store and the data files.
 */
function samePlace(a: LatLon, b: LatLon): boolean {
  return Math.abs(a.lat - b.lat) < SAME_PLACE_DEG && Math.abs(a.lon - b.lon) < SAME_PLACE_DEG;
}

function calloutItems(
  point: PointSel | null,
  askable: boolean,
  pending: boolean,
  answer: TrustAnswer | null,
  notice: Notice | null,
): CalloutItem[] {
  const items: CalloutItem[] = [];
  // A point that was chosen and has no answer yet: the way to ask is on the map, at the point.
  const open = point && askable && isFiniteNumber(point.lat) && isFiniteNumber(point.lon) ? point : null;
  if (open) {
    items.push({
      key: `${pending ? "asking" : "ask"} ${open.lat} ${open.lon}`,
      lat: open.lat,
      lon: open.lon,
      tone: "ok",
      kicker: "SELECTED POINT",
      title: fmtCoord(open.lat, open.lon),
      detail: pending ? ASKING_TEXT : "",
      action: pending
        ? undefined
        : {
            label: ASK_LABEL,
            run: () => {
              void askHere();
            },
          },
    });
  }
  const at = answer?.point;
  if (answer && at && isFiniteNumber(at.lat) && isFiniteNumber(at.lon) && !(open && samePlace(at, open))) {
    items.push({
      key: `answer ${answer.receipt_id} ${answer.as_of}`,
      lat: at.lat,
      lon: at.lon,
      tone: answer.trust_gps ? "ok" : "bad",
      kicker: `TRUST GPS: ${answer.trust_gps ? "YES" : "NO"}`,
      title: VERDICT_TEXT[answer.verdict] ?? String(answer.verdict),
      detail: `${fmtCoord(at.lat, at.lon)}, as of ${formatUtc(answer.as_of)}`,
    });
  }
  if (notice && isFiniteNumber(notice.lat) && isFiniteNumber(notice.lon)) {
    items.push({
      key: `notice ${notice.id} ${notice.valid_from}`,
      lat: notice.lat,
      lon: notice.lon,
      tone: "notice",
      kicker: "OFFICIAL NOTICE",
      title: String(notice.id),
      detail: `In force since ${formatUtc(notice.valid_from)}`,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// The map, outside React
// ---------------------------------------------------------------------------

type Hover = { kind: "hex"; index: number } | { kind: "pin"; pin: Pin };

interface Camera {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

/** Multiplier on column heights for a camera zoom. */
function columnScaleAt(zoom: number): number {
  const z = Math.round(zoom / COLUMN_SCALE_ZOOM_STEP) * COLUMN_SCALE_ZOOM_STEP;
  if (!(z > COLUMN_FULL_HEIGHT_ZOOM)) return 1;
  const sink = clamp((CLOSE_ZOOM - z) / (CLOSE_ZOOM - COLUMN_SINK_FROM_ZOOM), 0, 1);
  return 2 ** ((COLUMN_FULL_HEIGHT_ZOOM - z) * COLUMN_ZOOM_COMPENSATION) * sink;
}

function sameLayers(a: Layer[], b: Layer[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

interface Insets {
  right: number;
  bottom: number;
  /** the header strip; used for the callout cards only, the camera ignores it */
  top: number;
}
const NO_INSETS: Insets = { right: 0, bottom: 0, top: 0 };

/**
 * How much of the map is covered by page panels on the right and along the bottom, in pixels.
 * It asks the browser what lies on top of the map at a few sample points. Panels that are not ours
 * answer; the map itself, and anything that lets the pointer through, does not count.
 */
function measureInsets(root: HTMLElement): Insets {
  const rect = root.getBoundingClientRect();
  const width = rect.width;
  const height = rect.height;
  if (width < INSET_MIN_SIZE_PX || height < INSET_MIN_SIZE_PX) return NO_INSETS;
  const covered = (x: number, y: number): boolean => {
    const el = document.elementFromPoint(rect.left + x, rect.top + y);
    return el !== null && !root.contains(el);
  };

  // Right: the leftmost covered pixel in the right half, on the row where the cover reaches furthest.
  let right = 0;
  for (const row of INSET_ROWS) {
    for (let x = width * INSET_SCAN_FROM; x < width; x += INSET_STEP_PX) {
      if (covered(x, height * row)) {
        right = Math.max(right, width - x);
        break;
      }
    }
  }
  right = Math.min(right, width * INSET_MAX_SHARE);

  // Bottom: a strip counts only if it runs under every sampled column, so a small card does not.
  let bottom = Infinity;
  for (const column of INSET_COLUMNS) {
    let found = 0;
    for (let y = height * INSET_SCAN_FROM; y < height; y += INSET_STEP_PX) {
      if (covered((width - right) * column, y)) {
        found = height - y;
        break;
      }
    }
    bottom = Math.min(bottom, found);
  }
  if (!Number.isFinite(bottom)) bottom = 0;
  bottom = Math.min(bottom, height * INSET_MAX_SHARE);

  // Top: the lowest covered pixel near the top, under any sampled column. The header is taken to
  // run across the whole width, which is the cautious reading.
  let top = 0;
  for (const column of INSET_COLUMNS) {
    for (let y = 0; y < height * INSET_TOP_SHARE; y += INSET_STEP_PX) {
      if (covered((width - right) * column, y)) top = Math.max(top, y + INSET_STEP_PX);
    }
  }

  return { right: Math.round(right), bottom: Math.round(bottom), top: Math.round(top) };
}

/** Builds the map inside `host` and returns the function that takes it down again. */
function mountMap(
  host: HTMLDivElement,
  calloutLayer: HTMLDivElement,
  tip: HTMLDivElement,
  note: HTMLDivElement,
): () => void {
  let disposed = false;
  const callouts = createCallouts(calloutLayer);
  let calloutAnswer: TrustAnswer | null = null;
  let calloutNotice: Notice | null = null;
  let calloutPoint: PointSel | null = null;
  let calloutPending = false;
  /** The point object the last answer was for. A new click makes a new object, which can be asked about again. */
  let answeredFor: PointSel | null = null;
  /** The cards need moving: the camera, the map size, the panels or the content changed. */
  let placeDirty = true;
  let calloutError = "";
  const abort = new AbortController();

  let land: LandData | null = null;
  let aurora: AuroraPoint[] | null = null;
  let auroraLoading = false;
  let hover: Hover | null = null;
  let hoverX = 0;
  let hoverY = 0;

  const first = useStore.getState();
  let lastFlat = first.flat;
  let lastMode = first.mode;
  const camera: Camera = { ...START, pitch: first.flat ? FLAT_PITCH : START.pitch };
  let columnScale = columnScaleAt(camera.zoom);
  const sceneZoom = (): number => Math.round(camera.zoom / SCENE_ZOOM_STEP) * SCENE_ZOOM_STEP;
  let lastPoint: PointSel | null = first.point;

  const build = createSceneBuilder({
    onSourceClick: (source) => useStore.getState().setSelectedSource(source),
  });

  // ----- hover text: two lines, written by hand, never through React -----

  const tipMain = document.createElement("div");
  const tipSub = document.createElement("div");
  tipSub.style.color = THEME.textDim;
  tipSub.style.fontSize = "11px";
  tip.replaceChildren(tipMain, tipSub);
  let tipKey = "";
  let tipWidth = 0;
  let tipHeight = 0;

  const hideTip = (): void => {
    if (tipKey === "") return;
    tipKey = "";
    tip.style.display = "none";
  };

  const renderTip = (): void => {
    const s = useStore.getState();
    let key = "";
    let main = "";
    let sub = "";
    if (hover && hover.kind === "hex" && s.data) {
      const a = s.data.aircraft;
      const day = sceneDay(a, s.mode, s.dayIndex);
      const good = day >= 0 ? a.good[day]?.[hover.index] : undefined;
      const bad = day >= 0 ? a.bad[day]?.[hover.index] : undefined;
      if (isFiniteNumber(good) && isFiniteNumber(bad) && isObserved(good, bad)) {
        const total = good + bad;
        key = `hex ${hover.index} ${day}`;
        main = `${bad} of ${total} aircraft reported poor position accuracy (${Math.round((100 * bad) / total)}%)`;
        sub = formatDay(a.days[day]);
        if (s.mode === "live") sub += ", the newest day of aircraft data";
      }
    } else if (hover && hover.kind === "pin") {
      const src = hover.pin.source;
      key = `pin ${src.url}`;
      // A third-party title is shown as a quoted source title and nothing more.
      main = `“${shorten(String(src.title ?? ""), TITLE_MAX_CHARS)}”`;
      sub = `${src.domain}. First collected by Keenable: ${formatUtc(src.acquired_at)}.`;
    }
    if (key === "") {
      hideTip();
      return;
    }
    if (key !== tipKey) {
      // textContent, never innerHTML: source titles come from the open web.
      tipMain.textContent = main;
      tipSub.textContent = sub;
      tip.style.display = "block";
      tipWidth = tip.offsetWidth;
      tipHeight = tip.offsetHeight;
      tipKey = key;
    }
    const width = host.clientWidth;
    const height = host.clientHeight;
    let x = hoverX + TIP_OFFSET_PX;
    if (x + tipWidth > width - TIP_MARGIN_PX) x = hoverX - TIP_OFFSET_PX - tipWidth;
    let y = hoverY + TIP_OFFSET_PX;
    if (y + tipHeight > height - TIP_MARGIN_PX) y = hoverY - TIP_OFFSET_PX - tipHeight;
    x = Math.max(TIP_MARGIN_PX, x);
    y = Math.max(TIP_MARGIN_PX, y);
    tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };

  const onHover = (info: PickingInfo): void => {
    const id = info.layer?.id;
    const isCells = id === LAYER_ID.columns || id === LAYER_ID.columnsFlat || id === LAYER_ID.columnsClose;
    if (isCells && info.index >= 0) hover = { kind: "hex", index: info.index };
    else if (id === LAYER_ID.pins && info.object) hover = { kind: "pin", pin: info.object as Pin };
    else hover = null;
    hoverX = info.x;
    hoverY = info.y;
    renderTip();
  };

  const onClick = (info: PickingInfo, event: unknown): void => {
    if ((event as { rightButton?: boolean } | null)?.rightButton) return;
    const s = useStore.getState();
    let lat: number | undefined;
    let lon: number | undefined;
    if (!s.flat && info.layer?.id === LAYER_ID.columns && info.index >= 0 && s.data) {
      // A tall column covers ground that lies behind it, so the ground position under the
      // pointer is not the cell that was clicked. Take the centre of the clicked cell.
      const a = s.data.aircraft;
      const day = sceneDay(a, s.mode, s.dayIndex);
      const hex = a.hexes[info.index];
      if (hex && day >= 0 && dayLook(a, day).status[info.index] === CELL_HOT) {
        lat = hex.lat;
        lon = hex.lon;
      }
    }
    if (lat === undefined && info.coordinate) {
      lon = info.coordinate[0];
      lat = info.coordinate[1];
    }
    if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return;
    s.setPoint({
      lat: roundTo(clamp(lat, -MAX_POINT_LAT, MAX_POINT_LAT), POINT_DECIMALS),
      lon: roundTo(lon, POINT_DECIMALS),
    });
  };

  // ----- deck -----

  const devicePixels = (): number => Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXELS);
  let pixels = devicePixels();

  const viewState = (c: Camera): MapViewState => ({
    longitude: c.longitude,
    latitude: c.latitude,
    zoom: c.zoom,
    pitch: c.pitch,
    bearing: c.bearing,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    maxPitch: MAX_PITCH,
  });

  let insets: Insets = FIT_CAMERA_TO_PANELS ? measureInsets(host) : NO_INSETS;
  const makeView = (pad: Insets): DeckMapView =>
    new DeckMapView({
      id: VIEW_ID,
      repeat: false,
      clear: true,
      clearColor: [BG[0], BG[1], BG[2], 255],
      controller: CONTROLLER,
      // Moves the point the camera looks at to the middle of the uncovered part of the map.
      padding: { left: 0, top: 0, right: pad.right, bottom: pad.bottom },
    });

  const deck = new Deck({
    parent: host,
    width: "100%",
    height: "100%",
    style: { position: "absolute", left: "0", top: "0" },
    views: makeView(insets),
    initialViewState: viewState(camera),
    useDevicePixels: pixels,
    pickingRadius: PICK_RADIUS_PX,
    effects: [createLighting()],
    layers: [],
    getCursor: ({ isDragging }) => (isDragging ? "grabbing" : hover && hover.kind === "pin" ? "pointer" : "crosshair"),
    onViewStateChange: ({ viewState: v }) => {
      // deck.gl keeps its own view state. This remembers where the camera is, so a later move
      // starts from here, and holds the centre inside CENTER_BOX.
      const next = v as MapViewState;
      if (!isFiniteNumber(next.longitude) || !isFiniteNumber(next.latitude)) return undefined;
      const longitude = clamp(next.longitude, CENTER_BOX.west, CENTER_BOX.east);
      const latitude = clamp(next.latitude, CENTER_BOX.south, CENTER_BOX.north);
      camera.longitude = longitude;
      camera.latitude = latitude;
      if (isFiniteNumber(next.zoom)) camera.zoom = next.zoom;
      if (isFiniteNumber(next.pitch)) camera.pitch = next.pitch;
      if (isFiniteNumber(next.bearing)) camera.bearing = next.bearing;
      columnScale = columnScaleAt(camera.zoom);
      // The callout cards follow the camera. One coalesced frame does it, with no layer work
      // unless the column scale moved.
      placeDirty = true;
      schedule();
      if (longitude === next.longitude && latitude === next.latitude) return undefined;
      return { ...next, longitude, latitude } as typeof v;
    },
    onLoad: () => {
      placeDirty = true;
      schedule();
    },
    onResize: () => {
      placeDirty = true;
      schedule();
    },
    onHover,
    onClick,
  });

  /** Moves the callout cards to where their places are on screen now. */
  const placeCallouts = (): void => {
    let viewport;
    try {
      viewport = deck.getViewports()[0];
    } catch {
      return; // The GPU device is not ready yet. onLoad asks again.
    }
    if (!viewport) return;
    const vp = viewport;
    callouts.place(
      (lon, lat) => {
        const p = vp.project([lon, lat, 0]);
        return isFiniteNumber(p[0]) && isFiniteNumber(p[1]) ? [p[0], p[1]] : null;
      },
      {
        left: CALLOUT_MARGIN_PX,
        top: Math.max(insets.top, CALLOUT_MIN_TOP_PX) + CALLOUT_MARGIN_PX,
        right: vp.width - Math.max(insets.right, CALLOUT_MIN_RIGHT_PX) - CALLOUT_MARGIN_PX,
        bottom: vp.height - insets.bottom - CALLOUT_MARGIN_PX,
      },
    );
    placeDirty = false;
  };

  // ----- camera -----

  let moves = 0;
  /**
   * deck.gl applies a new `initialViewState` only if it differs from the last one it was given.
   * Alternating the duration by one millisecond makes two requests for the same place differ.
   */
  const nextDuration = (ms: number): number => ms + (moves++ % 2);

  const flyTo = (f: LatLon & { zoom?: number }, ms: number = FLY_MS): void => {
    if (!isFiniteNumber(f.lat) || !isFiniteNumber(f.lon)) return;
    camera.longitude = clamp(f.lon, CENTER_BOX.west, CENTER_BOX.east);
    camera.latitude = clamp(f.lat, CENTER_BOX.south, CENTER_BOX.north);
    if (isFiniteNumber(f.zoom)) camera.zoom = clamp(f.zoom, MIN_ZOOM, MAX_ZOOM);
    deck.setProps({
      initialViewState: {
        ...viewState(camera),
        transitionDuration: nextDuration(ms),
        transitionInterpolator: new FlyToInterpolator({ curve: FLY_CURVE }),
        transitionEasing: easeInOutCubic,
      },
    });
  };

  const tiltTo = (pitch: number): void => {
    camera.pitch = pitch;
    deck.setProps({
      initialViewState: {
        ...viewState(camera),
        transitionDuration: nextDuration(TILT_MS),
        transitionInterpolator: new LinearInterpolator(["pitch"]),
        transitionEasing: easeInOutCubic,
      },
    });
  };

  // ----- one frame: store state in, layer list out -----

  const scene: MapScene = {
    land: null,
    data: null,
    mode: first.mode,
    timeMs: first.timeMs,
    dayIndex: first.dayIndex,
    point: null,
    flat: first.flat,
    selectedSource: null,
    aurora: null,
    zoom: sceneZoom(),
    columnScale,
    pulse: 0,
    nowMs: Date.now(),
  };
  let raf = 0;
  let shown: Layer[] = [];
  let pulsePoint: PointSel | null = null;
  let pulseStart = 0;
  let lastError = "";

  const schedule = (): void => {
    if (raf === 0 && !disposed) raf = requestAnimationFrame(frame);
  };

  function frame(now: number): void {
    raf = 0;
    if (disposed) return;
    const s = useStore.getState();
    if (s.point !== pulsePoint) {
      pulsePoint = s.point;
      pulseStart = now;
    }
    scene.land = land;
    scene.data = s.data;
    scene.mode = s.mode;
    scene.timeMs = s.timeMs;
    scene.dayIndex = s.dayIndex;
    scene.point = s.point;
    scene.flat = s.flat;
    scene.selectedSource = s.selectedSource;
    scene.aurora = aurora;
    scene.zoom = sceneZoom();
    scene.columnScale = columnScale;
    scene.pulse = s.point ? (Math.max(0, now - pulseStart) % PULSE_MS) / PULSE_MS : 0;
    scene.nowMs = Date.now();
    try {
      const layers = build(scene);
      // A store change that does not touch the map (a console line, the wallet) ends here.
      if (!sameLayers(layers, shown)) {
        shown = layers;
        deck.setProps({ layers });
      }
    } catch (err) {
      // Keep the last good picture and report each distinct failure once, not sixty times a second.
      const message = err instanceof Error ? err.message : String(err);
      if (message !== lastError) {
        lastError = message;
        console.error("Map layers could not be built:", err);
      }
    }
    // Callout cards: new content when the answer or the notice in force changes, a new position
    // when the camera moved. On other frames this is two comparisons.
    try {
      const notice = s.data ? newestNoticeInForce(s.data.notices, s.mode, s.timeMs, scene.nowMs) : null;
      const answered = s.answer !== calloutAnswer || (calloutPending && !s.pending);
      if (answered && s.answer && s.point && samePlace(s.answer.point, s.point)) answeredFor = s.point;
      if (
        s.answer !== calloutAnswer ||
        notice !== calloutNotice ||
        s.point !== calloutPoint ||
        s.pending !== calloutPending
      ) {
        calloutAnswer = s.answer;
        calloutNotice = notice;
        calloutPoint = s.point;
        calloutPending = s.pending;
        const askable = s.point !== null && s.point !== answeredFor;
        callouts.setItems(calloutItems(s.point, askable, s.pending, s.answer, notice));
        placeDirty = true;
      }
      if (placeDirty) placeCallouts();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message !== calloutError) {
        calloutError = message;
        console.error("Map callouts could not be placed:", err);
      }
    }
    // The day can change under a resting pointer while the replay plays.
    if (hover && hover.kind === "hex") renderTip();
    // The pulse is the only thing that animates by itself, and only while a point is set.
    if (s.point) schedule();
  }

  // ----- outside data: the base map, and the aurora in live mode -----

  fetch(LAND_URL, { signal: abort.signal })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((json: unknown) => {
      if (disposed) return;
      land = prepareLand(json);
      schedule();
    })
    .catch((err: unknown) => {
      if (disposed || abort.signal.aborted) return;
      console.error(`Base map could not be loaded from ${LAND_URL}:`, err);
      note.textContent = `Base map unavailable: ${LAND_URL} did not load.`;
      note.style.display = "block";
    });

  const loadAurora = (): void => {
    if (auroraLoading || disposed) return;
    auroraLoading = true;
    fetch(AURORA_URL, { signal: abort.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json: unknown) => {
        if (disposed) return;
        aurora = parseAurora(json);
        schedule();
      })
      .catch((err: unknown) => {
        if (disposed || abort.signal.aborted) return;
        // The sun card reports that the source is unavailable. The map draws no aurora.
        console.warn("Aurora layer not drawn: the live sun data did not load.", err);
      })
      .finally(() => {
        auroraLoading = false;
      });
  };

  // ----- panels over the map -----

  const settleTimers: number[] = [];
  const fitToPanels = (): void => {
    if (disposed || !FIT_CAMERA_TO_PANELS) return;
    const next = measureInsets(host);
    const cameraSame =
      Math.abs(next.right - insets.right) < INSET_TOLERANCE_PX &&
      Math.abs(next.bottom - insets.bottom) < INSET_TOLERANCE_PX;
    if (cameraSame && Math.abs(next.top - insets.top) < INSET_TOLERANCE_PX) return;
    insets = next;
    if (!cameraSame) deck.setProps({ views: makeView(insets) });
    placeDirty = true;
    schedule();
  };
  /** The page lays its panels out over a few frames; measure once it has settled. */
  const fitSoon = (): void => {
    if (!FIT_CAMERA_TO_PANELS) return;
    while (settleTimers.length > 0) window.clearTimeout(settleTimers.pop());
    for (const ms of INSET_SETTLE_MS) settleTimers.push(window.setTimeout(fitToPanels, ms));
  };
  window.addEventListener("resize", fitSoon);

  // ----- store -----

  let hadData = first.data !== null;
  const react = (): void => {
    if (disposed) return;
    const s = useStore.getState();
    if (!hadData && s.data) {
      // The timeline appears when the data arrives and covers the bottom of the map.
      hadData = true;
      fitSoon();
    }
    if (s.flat !== lastFlat) {
      lastFlat = s.flat;
      tiltTo(s.flat ? FLAT_PITCH : START.pitch);
    }
    if (s.mode !== lastMode) {
      lastMode = s.mode;
      if (s.mode === "live") loadAurora();
    }
    if (s.point !== lastPoint) {
      lastPoint = s.point;
      const p = s.point;
      if (p && p.label && isFiniteNumber(p.lat) && isFiniteNumber(p.lon)) {
        flyTo({ lat: p.lat, lon: p.lon, zoom: ASK_END_ZOOM }, ASK_FLY_MS);
      }
    }
    if (s.focus) {
      const target = s.focus;
      // Clearing the request calls this function again; by then `focus` is null.
      s.setFocus(null);
      flyTo(target);
    }
    schedule();
  };
  const unsubscribe = useStore.subscribe(react);

  // ----- browser events -----

  const onPointerLeave = (): void => {
    hover = null;
    hideTip();
  };
  const onContextMenu = (e: Event): void => e.preventDefault(); // right-drag rotates the map
  host.addEventListener("pointerleave", onPointerLeave);
  host.addEventListener("contextmenu", onContextMenu);

  // A window dragged from the laptop screen to the projector changes its pixel ratio.
  let ratioQuery: MediaQueryList | null = null;
  const onRatioChange = (): void => {
    const next = devicePixels();
    if (next !== pixels) {
      pixels = next;
      deck.setProps({ useDevicePixels: next });
    }
    watchRatio();
  };
  function watchRatio(): void {
    ratioQuery?.removeEventListener("change", onRatioChange);
    ratioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    ratioQuery.addEventListener("change", onRatioChange);
  }
  watchRatio();

  // First picture, then anything the store already asked for before the map existed.
  frame(performance.now());
  fitSoon();
  if (first.mode === "live") loadAurora();
  react();

  return () => {
    disposed = true;
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
    unsubscribe();
    abort.abort();
    host.removeEventListener("pointerleave", onPointerLeave);
    host.removeEventListener("contextmenu", onContextMenu);
    ratioQuery?.removeEventListener("change", onRatioChange);
    window.removeEventListener("resize", fitSoon);
    while (settleTimers.length > 0) window.clearTimeout(settleTimers.pop());
    callouts.destroy();
    deck.finalize();
    // If the map is taken down before its GPU device is ready (React strict mode mounts twice
    // in development), deck.gl leaves its canvas behind. Clear the host so canvases never pile up.
    host.replaceChildren();
    tip.style.display = "none";
    tip.replaceChildren();
    note.style.display = "none";
    note.textContent = "";
  };
}

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

export default function MapView() {
  const hostRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const calloutRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const tip = tipRef.current;
    const note = noteRef.current;
    const calloutLayer = calloutRef.current;
    if (!host || !tip || !note || !calloutLayer) return;
    // Start on the next frame. In development React mounts every component twice (strict mode);
    // the first mount is cancelled here before it creates a WebGL context it would only throw away.
    let unmount: (() => void) | null = null;
    const start = requestAnimationFrame(() => {
      unmount = mountMap(host, calloutLayer, tip, note);
    });
    return () => {
      cancelAnimationFrame(start);
      if (unmount) unmount();
    };
  }, []);

  return (
    <div style={rootStyle}>
      <div ref={hostRef} style={hostStyle} />
      <div ref={calloutRef} style={calloutStyle} />
      <div ref={noteRef} style={noteStyle} role="status" />
      <div ref={tipRef} style={tipStyle} role="tooltip" />
    </div>
  );
}
