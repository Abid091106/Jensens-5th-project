// deck.gl layers for the map. Owned by the Map workstream.
//
// Performance contract
// - Data arrays and accessor functions are built once per data object (and once per day for the
//   aircraft layers) and then reused. Nothing here allocates data on a per-frame basis.
// - Every builder returns the same Layer instance while its inputs are unchanged, and deck.gl
//   skips a layer instance it has already seen. So a change of `timeMs` alone re-creates one
//   small layer (the source pins, whose filter range moves) and touches no GPU attribute.

import type { AccessorContext, Color, Layer, Material, PickingInfo, Position } from "@deck.gl/core";
import { AmbientLight, DirectionalLight, LightingEffect } from "@deck.gl/core";
import { DataFilterExtension } from "@deck.gl/extensions";
import type { DataFilterExtensionProps } from "@deck.gl/extensions";
import { H3HexagonLayer, MVTLayer, TileLayer } from "@deck.gl/geo-layers";
import type { GeoBoundingBox } from "@deck.gl/geo-layers";
import { BitmapLayer, GeoJsonLayer, IconLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Parameters } from "@luma.gl/core";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { CITIES, REGIONS } from "../config/app";
import { RULE } from "../config/rule";
import { THEME, shareToRgb } from "../config/theme";
import { isHot, isObserved } from "./aircraft-core";
import {
  IMAGERY,
  LAND_BOX,
  clamp,
  destination,
  geodesicCircle,
  graticulePaths,
  hashString,
  haversineKm,
  hexToRgb,
  isFiniteNumber,
  mercatorX,
  mercatorY,
  outlinePaths,
} from "./geoMath";
import type { Box, LonLat } from "./geoMath";
import type { ClientData, PointSel } from "./store";
import type { AircraftData, Notice, NoticesData, Source, SourcesData, SunData } from "./types";
import { auroraEdgeLatitude, geomagneticLatitude } from "./geomag";

// ---------------------------------------------------------------------------
// Settings. Visual tuning lives here and nowhere else.
// ---------------------------------------------------------------------------

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

const rgba = (c: RGB, a: number): RGBA => [c[0], c[1], c[2], a];

const BG = hexToRgb(THEME.bg);
const TEXT = hexToRgb(THEME.text);
const TEXT_DIM = hexToRgb(THEME.textDim);
const NOTICE = hexToRgb(THEME.notice);
const SUN = hexToRgb(THEME.sun);
const MINT = hexToRgb(THEME.ok);
const ORANGE = hexToRgb(THEME.bad);

const HOUR_MS = 3_600_000;
const OPAQUE = 255;

export const LAYER_ID = {
  land: "land",
  imageFar: "image-far",
  imageNear: "image-near",
  satellite: "satellite-tiles",
  ortho: "ortho-tiles",
  buildings: "buildings",
  landEdge: "land-edge",
  graticule: "graticule",
  aurora: "aurora",
  solarZone: "solar-zone",
  columns: "columns",
  columnsFlat: "columns-flat",
  columnsClose: "columns-close",
  glow: "glow",
  area: "area",
  notices: "notices",
  noticeLabels: "notice-labels",
  pins: "pins",
  pinSelected: "pin-selected",
  dronePulse: "drone-pulse",
  drone: "drone",
  cityDots: "city-dots",
  cityLabels: "city-labels",
} as const;

// Base map
const LAND_FILL = rgba(hexToRgb(THEME.land), OPAQUE);
/** The coastline is a thin light stroke over the satellite image. */
const LAND_EDGE = rgba(TEXT, 58);
const LAND_EDGE_PX = 1;
const GRATICULE_RGBA = rgba(TEXT, 13);

// Satellite image under everything (public/geo, written by scripts/build-imagery.ts)
const IMAGE_DIR = "/geo/";
/**
 * Grade: the photograph is multiplied by this colour and partly desaturated, so it sits back as a
 * dark neutral ground and the data and labels stay readable. 255, 255, 255 and 0 show it as it is.
 */
const IMAGE_TINT: RGB = [196, 201, 212];
const IMAGE_DESATURATE = 0.45;

// Close-range ground and buildings, loaded on demand from open services. None of this is mounted in
// the overview, where the two images above are enough. Requests carry tile numbers and nothing else.
/** Sentinel-2 cloudless 2016 by EOX (CC BY 4.0), about 10 m per pixel. */
const SAT_TILE_URL = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg";
const SAT_TILE_PX = 256;
const SAT_MAX_TILE_ZOOM = 13;
/** The tiles fade in between these camera zooms. Below the first the layer is not mounted. */
const SAT_FADE_FROM_ZOOM = 6.5;
const SAT_FADE_TO_ZOOM = 7.2;
const SAT_TINT: RGB = [214, 217, 224];
const SAT_DESATURATE = 0.25;
const SAT_MAX_REQUESTS = 8;
const SAT_CACHE_TILES = 320;

/** City of Helsinki orthophoto (CC BY 4.0): a WMS, asked for one Web Mercator tile at a time. Helsinki only. */
const ORTHO_WMS_URL = "https://kartta.hel.fi/ws/geoserver/avoindata/wms";
const ORTHO_WMS_LAYER = "avoindata:Ortoilmakuva_2026_5cm";
/** JPEG where the photo covers the tile, PNG with transparency at the edge of the photo. */
const ORTHO_FORMAT = "image/vnd.jpeg-png";
const ORTHO_EXTENT: Box = [24.78, 60.1, 25.27, 60.3];
const ORTHO_MOUNT_ZOOM = 12.5;
const ORTHO_MIN_TILE_ZOOM = 12;
const ORTHO_MAX_TILE_ZOOM = 18;
const ORTHO_TILE_PX = 256;
const ORTHO_TINT: RGB = [204, 207, 214];
const ORTHO_DESATURATE = 0.2;
const ORTHO_MAX_REQUESTS = 6;
const ORTHO_CACHE_TILES = 200;

/** Buildings from OpenStreetMap, as OpenFreeMap vector tiles (OpenMapTiles schema). This is the TileJSON address. */
const BUILDINGS_TILEJSON_URL = "https://tiles.openfreemap.org/planet";
const BUILDINGS_SOURCE_LAYER = "building";
const BUILDINGS_MOUNT_ZOOM = 13;
const BUILDINGS_MIN_TILE_ZOOM = 13;
const BUILDINGS_MAX_TILE_ZOOM = 14;
/** Used when a building carries no height. */
const BUILDINGS_DEFAULT_HEIGHT_M = 8;
const BUILDINGS_RGBA: RGBA = [66, 69, 76, 255];
const BUILDINGS_MATERIAL: Material = { ambient: 0.5, diffuse: 0.62, shininess: 1, specularColor: [0, 0, 0] };
const BUILDINGS_MAX_REQUESTS = 6;
const BUILDINGS_CACHE_TILES = 96;
/** The vector tile parser runs in a worker served by this app: a copy of node_modules/@loaders.gl/mvt/dist/mvt-worker.js. */
const MVT_WORKER_URL = "/geo/mvt-worker.js";

/** The coastline and graticule are coarse; they are dropped once real ground is on screen. */
const OUTLINE_FADE_FROM_ZOOM = 7.2;
const OUTLINE_HIDE_ZOOM = 8;
/**
 * A layer that is switched on at a zoom stays on until the camera is this much further out, so a
 * camera easing to rest near the threshold cannot switch it on and off.
 */
const GATE_HYSTERESIS_ZOOM = 0.4;
/** From this camera zoom the cells are a flat tint with a thin outline, so the ground shows through. */
export const CLOSE_ZOOM = 9;
const CLOSE_HOT_FILL_ALPHA = 54;
const CLOSE_HOT_LINE_ALPHA = 215;
const CLOSE_CALM_FILL_ALPHA = 4;
const CLOSE_CALM_LINE_ALPHA = 24;
const CELL_LINE_PX = 1;
/** The glow fades out between these camera zooms: close in, one sprite would cover the whole screen. */
const GLOW_FADE_FROM_ZOOM = 7.4;
const GLOW_FADE_TO_ZOOM = 9;
/** Opacities that follow the zoom move in steps of this size, so a layer is not rebuilt for every small change. */
const ZOOM_OPACITY_STEP = 0.05;
const GRATICULE_STEP_DEG = 5;
const GRATICULE_PX = 1;

// Interference columns
/**
 * false: one instanced hexagon shape for every cell (deck.gl ColumnLayer), the lightest path.
 * Cells far from the screen centre are drawn a few degrees rotated. true: every cell is drawn with
 * its exact H3 outline (PolygonLayer). With about 700 cells both are far inside the frame budget.
 */
const HEX_HIGH_PRECISION = true;
const HEX_COVERAGE = 0.86;
/** Column height in metres at a share just over RULE.HOT_SHARE, and at a share of 1. */
// Kept low on purpose: hot cells read as glowing zones on the ground, and height is only an accent.
const COLUMN_M_AT_THRESHOLD = 2_500;
const COLUMN_M_AT_FULL = 60_000;
/** The share drawn at full height. The November hot cells run from 0.11 to 0.49, so the tallest is near full height. */
const COLUMN_FULL_SHARE = 0.5;
/**
 * Shape of the height curve between those two heights. 1 is linear in the share.
 * 0.5 (square root) lifts the middle of the range: in the November data the hot cells have
 * shares of 0.11 to 0.49, which a linear scale would draw as short stubs.
 * This changes heights only. Colour and the hover text always show the share itself.
 */
const COLUMN_HEIGHT_EXPONENT = 1;
/** Observed cells that are not hot: a low, dim slab. */
/** Observed cells that are not hot: a barely visible tile, so the satellite image shows through. */
const SLAB_M = 600;
const SLAB_RGBA = rgba(TEXT, 12);
/** Hot tiles are slightly translucent. */
const HOT_ALPHA = 218;

// Glow over hot cells: one soft round sprite per hot cell, added to the picture (light adds up
// where hot cells cluster, so a cluster reads as one zone).
const GLOW_RGB = ORANGE;
const GLOW_SPRITE_PX = 128;
/** Diameter on the ground. A cell is about 45 km across, so the light spills over its neighbours. */
const GLOW_DIAMETER_M = 124_000;
/** Sprite opacity from the centre (0) to the rim (1). */
const GLOW_FALLOFF: [number, number][] = [
  [0, 1],
  [0.3, 0.55],
  [0.62, 0.16],
  [1, 0],
];
/** Glow strength (0 to 255) at a share just over RULE.HOT_SHARE, and at GLOW_FULL_SHARE and above. */
const GLOW_ALPHA_MIN = 34;
const GLOW_ALPHA_MAX = 88;
const GLOW_FULL_SHARE = 0.5;
const GLOW_ALPHA_CUTOFF = 0.004;
/** Columns and dots ease to the new day over this long. */
const DAY_TRANSITION_MS = 600;
const HOVER_HIGHLIGHT: RGBA = [255, 255, 255, 46];
/** Matte faces: ambient plus diffuse, no specular highlight. Top face about 1.0, lit side about 0.7, shaded side about 0.42. */
const COLUMN_MATERIAL: Material = { ambient: 0.42, diffuse: 0.67, shininess: 1, specularColor: [0, 0, 0] };
/** Direction the light travels in map space: x east, y north, z up. From the south-west, steeply down. */
const LIGHT_DIRECTION: [number, number, number] = [0.5, 0.7, -1.5];

/**
 * Height of ground overlays (area circle, notice rings) in metres: just above the slabs,
 * so the lines are not buried by them, and low enough that columns in front still hide them.
 */
const OVERLAY_Z_M = 0;
const CIRCLE_STEPS = 128;

// Area circle
const AREA_RGBA = rgba(MINT, 225);
const AREA_FILL_RGBA = rgba(MINT, 15);
const AREA_PX = 1.5;

// Official notices
const NOTICE_LINE_RGBA = rgba(NOTICE, 235);
const NOTICE_LINE_ENDED_RGBA = rgba(NOTICE, 96);
const NOTICE_FILL_RGBA = rgba(NOTICE, 20);
const NOTICE_FILL_ENDED_RGBA = rgba(NOTICE, 6);
const NOTICE_PX = 1.25;
const NOTICE_LABEL_PX = 11;
const NOTICE_LABEL_RGBA = rgba(NOTICE, OPAQUE);
const NOTICE_LABEL_ENDED_RGBA = rgba(NOTICE, 130);
/** Labels of notices closer together than this are stacked instead of overprinted. */
const NOTICE_LABEL_STACK_KM = 90;
const NOTICE_LABEL_GAP_PX = 5;
const NOTICE_LABEL_LINE_PX = 13;

// Source pins
/**
 * false: no pins on the map. The sources stay in each answer and in the receipt replay. A pin was
 * placed round its region's centre, not at a real address, and pins never expired, so they read as noise.
 */
const SHOW_SOURCE_PINS: boolean = false;
/** The fullest region's pins spread this far from its anchor. Other regions use the same spacing. */
const PIN_SPREAD_KM = 55;
const GOLDEN_ANGLE_DEG = 137.50776405003785;
const PIN_RADIUS_M = 3_500;
const PIN_MIN_PX = 2.5;
const PIN_MAX_PX = 5;
const PIN_STROKE_PX = 1;
const PIN_ALPHA = 235;
const PIN_RGBA: Record<Source["kind"], RGBA> = {
  // One look for every kind: a small white dot is a page Keenable found, and nothing else on the map is.
  news: rgba(hexToRgb(THEME.source), PIN_ALPHA),
  social: rgba(hexToRgb(THEME.source), PIN_ALPHA),
  official: rgba(hexToRgb(THEME.source), PIN_ALPHA),
  other: rgba(hexToRgb(THEME.source), PIN_ALPHA),
};
/** A pin grows in over this many replay hours after Keenable first collected the page. */
const PIN_FADE_HOURS = 10;
/** Filter bounds. Pin values are hours since the first display day, so they are never negative. */
const FILTER_MIN = -2;
const FILTER_SOFT_MIN = -1;
const FILTER_MAX = 1_000_000;
const PIN_SELECTED_PX = 9;
const PIN_SELECTED_LINE_PX = 1.5;

// Drone marker
const DRONE_PX = 3.5;
const DRONE_STROKE_PX = 1.5;
const PULSE_MIN_PX = 6;
const PULSE_MAX_PX = 40;
const PULSE_LINE_PX = 1.5;
const PULSE_OPACITY = 0.6;
/** Length of one pulse. MapView drives the phase. */
export const PULSE_MS = 3_400;

// Labels
const LABEL_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const LABEL_WEIGHT = 500;
const CITY_LABEL_PX = 12;
const CITY_LABEL_OFFSET: [number, number] = [7, 0];
const CITY_DOT_PX = 1.25;
/**
 * Signed-distance glyphs so labels can carry a dark outline. The atlas is drawn at 32 px because the
 * labels are small; `radius` and `buffer` leave room for the outline.
 */
const LABEL_FONT_SETTINGS = { sdf: true, fontSize: 32, buffer: 6, radius: 8, smoothing: 0.2 };
/** In atlas pixels, at most `radius`. 6 of 8 gives an outline of about 1.7 px on a 12 px label. */
const LABEL_OUTLINE = 6;
const LABEL_OUTLINE_RGBA = rgba(BG, OPAQUE);

// Aurora (live mode)
/** NOAA aurora map values run 0 to 100. Points below this are not drawn. */
const AURORA_MIN_VALUE = 3;
/** The value drawn at full strength. */
const AURORA_FULL_VALUE = 50;
const AURORA_ALPHA_MIN = 18;
const AURORA_ALPHA_MAX = 120;
/** The NOAA grid is 1 degree. At 65 N that is about 47 km east to west. */
const AURORA_DOT_M = 22_000;

/** Drawn over everything, columns included: pins, the drone and labels must stay readable. */
const ON_TOP: Parameters = { depthCompare: "always", depthWriteEnabled: false };
/**
 * The flat ground stack (images, tiles, coast, flat cells, rings) lies in one plane. Its layers do not
 * test or write depth: they are drawn in list order, so they can never flicker against each other
 * when the map is tilted. Only real 3D (columns, buildings) uses the depth buffer.
 */
const GROUND: Parameters = ON_TOP;
const SOLID: Parameters = {};

/** Additive: the sprite's light is added to what is already drawn, never darkens it, and ignores depth. */
const GLOW_PARAMETERS: Parameters = {
  depthCompare: "always",
  depthWriteEnabled: false,
  blend: true,
  blendColorOperation: "add",
  blendColorSrcFactor: "src-alpha",
  blendColorDstFactor: "one",
  blendAlphaOperation: "add",
  blendAlphaSrcFactor: "zero",
  blendAlphaDstFactor: "one",
};

const easeInOut = (t: number): number => t * t * (3 - 2 * t);
const easeOut = (t: number): number => 1 - (1 - t) ** 3;

const ZERO = [0];
const COLUMN_TRANSITIONS = {
  // `enter` makes columns rise from the ground the first time the data arrives.
  getElevation: { duration: DAY_TRANSITION_MS, easing: easeInOut, enter: () => ZERO },
  getFillColor: { duration: DAY_TRANSITION_MS, easing: easeInOut },
  getLineColor: { duration: DAY_TRANSITION_MS, easing: easeInOut },
};
const GLOW_TRANSITIONS = {
  getColor: { duration: DAY_TRANSITION_MS, easing: easeInOut },
  getSize: { duration: DAY_TRANSITION_MS, easing: easeInOut },
};
const GLOW_ICON = "glow";
const GLOW_MAPPING = { [GLOW_ICON]: { x: 0, y: 0, width: GLOW_SPRITE_PX, height: GLOW_SPRITE_PX, mask: true } };
const getGlowIcon = (): string => GLOW_ICON;

const PIN_EXTENSIONS = [new DataFilterExtension({ filterSize: 1 })];

// ---------------------------------------------------------------------------
// Scene inputs
// ---------------------------------------------------------------------------

export interface LandData {
  geojson: FeatureCollection<Polygon | MultiPolygon>;
  /** coast and border lines, without the segments where the file was clipped */
  edges: LonLat[][];
}

export interface AuroraPoint {
  lat: number;
  lon: number;
  v: number;
}

/** Everything the map draws from. MapView fills it from the store on each change. */
export interface MapScene {
  land: LandData | null;
  data: ClientData | null;
  mode: "replay" | "live";
  timeMs: number;
  dayIndex: number;
  point: PointSel | null;
  flat: boolean;
  selectedSource: Source | null;
  aurora: AuroraPoint[] | null;
  /** camera zoom; decides which close-range layers are mounted */
  zoom: number;
  /** multiplier on column heights: 1 in the start view, smaller when the camera is closer */
  columnScale: number;
  /** phase of the drone pulse, 0 to 1 */
  pulse: number;
  /** wall-clock time, used in live mode to decide which notices are valid now */
  nowMs: number;
}

export interface SceneHandlers {
  onSourceClick: (source: Source) => void;
}

// ---------------------------------------------------------------------------
// Small tools
// ---------------------------------------------------------------------------

/** Remembers the last result. Arguments are compared by identity. */
/**
 * Counts scene builds. deck.gl finalises a layer when it is left out of one frame's list, and a
 * finalised layer cannot be drawn again. So a remembered value that was not asked for in the
 * previous build is made again instead of being handed back.
 */
let sceneFrame = 0;

/**
 * True when deck.gl has dropped this layer (or any layer of this list). deck.gl marks such a layer
 * with a lifecycle text that ends in "garbage collection". It must not be handed back.
 */
function isSpent(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(isSpent);
  if (typeof v !== "object" || v === null) return false;
  const life = (v as { lifecycle?: unknown }).lifecycle;
  return typeof life === "string" && life.toLowerCase().includes("garbage collection");
}

function memo<A extends readonly unknown[], R>(make: (...args: A) => R): (...args: A) => R {
  let prev: A | undefined;
  let value!: R;
  let lastFrame = -1;
  return (...args: A): R => {
    const skippedAFrame = lastFrame !== sceneFrame && lastFrame !== sceneFrame - 1;
    lastFrame = sceneFrame;
    if (prev !== undefined && !skippedAFrame && !isSpent(value)) {
      let same = true;
      for (let i = 0; i < args.length; i++) {
        if (!Object.is(args[i], prev[i])) {
          same = false;
          break;
        }
      }
      if (same) return value;
    }
    value = make(...args);
    prev = args;
    return value;
  };
}

const identity = <T,>(d: T): T => d;

// ---------------------------------------------------------------------------
// Base map
// ---------------------------------------------------------------------------

/** Checks the fetched land file and derives the coast lines. Throws if the file is not what build-geo.ts writes. */
export function prepareLand(raw: unknown): LandData {
  const fc = raw as Partial<FeatureCollection> | null;
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features) || fc.features.length === 0) {
    throw new Error("land.json is not a GeoJSON feature collection with features");
  }
  const bbox: unknown = fc.bbox;
  const box: Box =
    Array.isArray(bbox) && bbox.length === 4 && bbox.every(isFiniteNumber)
      ? [bbox[0], bbox[1], bbox[2], bbox[3]]
      : LAND_BOX;
  const polygons: number[][][][] = [];
  for (const f of fc.features) {
    const g = f?.geometry;
    if (!g) continue;
    if (g.type === "Polygon") polygons.push(g.coordinates);
    else if (g.type === "MultiPolygon") for (const p of g.coordinates) polygons.push(p);
  }
  if (polygons.length === 0) throw new Error("land.json has no polygons");
  return { geojson: fc as FeatureCollection<Polygon | MultiPolygon>, edges: outlinePaths(polygons, box) };
}

function landLayers(land: LandData | null, edgeOpacity: number): Layer[] {
  if (!land) return [];
  const out: Layer[] = [
    new GeoJsonLayer({
      id: LAYER_ID.land,
      parameters: GROUND,
      data: land.geojson,
      filled: true,
      stroked: false,
      getFillColor: LAND_FILL,
    }),
  ];
  if (edgeOpacity <= 0) return out;
  out.push(
    new PathLayer<LonLat[]>({
      id: LAYER_ID.landEdge,
      opacity: edgeOpacity,
      parameters: GROUND,
      data: land.edges,
      getPath: identity,
      getColor: LAND_EDGE,
      getWidth: LAND_EDGE_PX,
      widthUnits: "pixels",
    }),
  );
  return out;
}

function graticuleLayer(opacity: number): Layer {
  return new PathLayer<LonLat[]>({
    id: LAYER_ID.graticule,
    opacity,
    parameters: GROUND,
    data: graticulePaths(LAND_BOX, GRATICULE_STEP_DEG),
    getPath: identity,
    getColor: GRATICULE_RGBA,
    getWidth: GRATICULE_PX,
    widthUnits: "pixels",
  });
}

/** The satellite image: a wide coarse picture out to the horizon, and a sharp one of the region on top of it. */
function imageLayers(): Layer[] {
  const layer = (id: string, part: { file: string; box: Box }): Layer =>
    new BitmapLayer({
      id,
      parameters: GROUND,
      image: IMAGE_DIR + part.file,
      bounds: [part.box[0], part.box[1], part.box[2], part.box[3]],
      tintColor: IMAGE_TINT,
      desaturate: IMAGE_DESATURATE,
    });
  return [layer(LAYER_ID.imageFar, IMAGERY.far), layer(LAYER_ID.imageNear, IMAGERY.near)];
}

/** Draws one loaded tile image. Shared by the two tile layers. */
function tileImage(tint: RGB, desaturate: number) {
  return (props: { id: string; data?: unknown; tile: { boundingBox: number[][] } }): Layer | null => {
    if (!props.data) return null;
    const [min, max] = props.tile.boundingBox;
    return new BitmapLayer(props as object, {
      data: undefined,
      parameters: GROUND,
      image: props.data as ImageBitmap,
      bounds: [min[0], min[1], max[0], max[1]],
      tintColor: tint,
      desaturate,
    });
  };
}
const renderSatTile = tileImage(SAT_TINT, SAT_DESATURATE);
const renderOrthoTile = tileImage(ORTHO_TINT, ORTHO_DESATURATE);

/** Satellite ground for close views. Tiles load in the background; until one arrives the image under it shows. */
function satelliteLayer(opacity: number): Layer {
  return new TileLayer({
    id: LAYER_ID.satellite,
    data: SAT_TILE_URL,
    tileSize: SAT_TILE_PX,
    maxZoom: SAT_MAX_TILE_ZOOM,
    extent: [LAND_BOX[0], LAND_BOX[1], LAND_BOX[2], LAND_BOX[3]],
    refinementStrategy: "best-available",
    maxRequests: SAT_MAX_REQUESTS,
    maxCacheSize: SAT_CACHE_TILES,
    opacity,
    // Kept mounted, with its tiles, a little past the point where it has faded out.
    visible: opacity > 0,
    renderSubLayers: renderSatTile,
  });
}

/** Sharp aerial photograph of Helsinki, over the satellite tiles. */
function orthoLayer(): Layer {
  return new TileLayer({
    id: LAYER_ID.ortho,
    tileSize: ORTHO_TILE_PX,
    minZoom: ORTHO_MIN_TILE_ZOOM,
    maxZoom: ORTHO_MAX_TILE_ZOOM,
    extent: [ORTHO_EXTENT[0], ORTHO_EXTENT[1], ORTHO_EXTENT[2], ORTHO_EXTENT[3]],
    refinementStrategy: "best-available",
    maxRequests: ORTHO_MAX_REQUESTS,
    maxCacheSize: ORTHO_CACHE_TILES,
    getTileData: async (tile) => {
      const b = tile.bbox as GeoBoundingBox;
      const query = new URLSearchParams({
        SERVICE: "WMS",
        VERSION: "1.1.1",
        REQUEST: "GetMap",
        LAYERS: ORTHO_WMS_LAYER,
        STYLES: "",
        FORMAT: ORTHO_FORMAT,
        TRANSPARENT: "true",
        SRS: "EPSG:3857",
        BBOX: [mercatorX(b.west), mercatorY(b.south), mercatorX(b.east), mercatorY(b.north)].map((v) => v.toFixed(2)).join(","),
        WIDTH: String(ORTHO_TILE_PX),
        HEIGHT: String(ORTHO_TILE_PX),
      });
      const res = await fetch(`${ORTHO_WMS_URL}?${query.toString()}`, { signal: tile.signal });
      if (!res.ok) throw new Error(`orthophoto tile: HTTP ${res.status}`);
      return createImageBitmap(await res.blob());
    },
    renderSubLayers: renderOrthoTile,
  });
}

const buildingHeight = (f: { properties?: Record<string, unknown> | null }): number => {
  const h = Number(f.properties?.render_height);
  return Number.isFinite(h) && h > 0 ? h : BUILDINGS_DEFAULT_HEIGHT_M;
};

/** Extruded building footprints. Only the building layer of each vector tile is parsed, in a worker. */
function buildingsLayer(): Layer {
  return new MVTLayer({
    id: LAYER_ID.buildings,
    data: BUILDINGS_TILEJSON_URL,
    minZoom: BUILDINGS_MIN_TILE_ZOOM,
    maxZoom: BUILDINGS_MAX_TILE_ZOOM,
    loadOptions: { mvt: { layers: [BUILDINGS_SOURCE_LAYER], workerUrl: MVT_WORKER_URL } },
    // A parent tile and its children never draw the same building twice.
    refinementStrategy: "no-overlap",
    maxRequests: BUILDINGS_MAX_REQUESTS,
    maxCacheSize: BUILDINGS_CACHE_TILES,
    extruded: true,
    filled: true,
    stroked: false,
    getElevation: buildingHeight,
    getFillColor: BUILDINGS_RGBA,
    material: BUILDINGS_MATERIAL,
    pickable: false,
  });
}

function cityLayers(): Layer[] {
  type City = (typeof CITIES)[number];
  const getPosition = (c: City): Position => [c.lon, c.lat];
  return [
    new ScatterplotLayer<City>({
      id: LAYER_ID.cityDots,
      data: CITIES,
      getPosition,
      getRadius: CITY_DOT_PX,
      radiusUnits: "pixels",
      // Dim, so a city marker is not taken for a source pin.
      getFillColor: rgba(TEXT_DIM, 210),
      stroked: false,
      billboard: true,
      parameters: ON_TOP,
    }),
    new TextLayer<City>({
      id: LAYER_ID.cityLabels,
      data: CITIES,
      getPosition,
      getText: (c) => c.name,
      getSize: CITY_LABEL_PX,
      getColor: rgba(TEXT, 228),
      getTextAnchor: "start",
      getAlignmentBaseline: "center",
      getPixelOffset: CITY_LABEL_OFFSET,
      fontFamily: LABEL_FONT,
      fontWeight: LABEL_WEIGHT,
      fontSettings: LABEL_FONT_SETTINGS,
      // City names carry letters outside ASCII (Tromsø, Gdańsk, Umeå).
      characterSet: "auto",
      outlineWidth: LABEL_OUTLINE,
      outlineColor: LABEL_OUTLINE_RGBA,
      parameters: ON_TOP,
    }),
  ];
}

/** Ambient light plus one directional light, so column faces read as faces. */
export function createLighting(): LightingEffect {
  return new LightingEffect({
    ambient: new AmbientLight({ color: [255, 255, 255], intensity: 1 }),
    key: new DirectionalLight({ color: [255, 255, 255], intensity: 1, direction: LIGHT_DIRECTION }),
  });
}

// ---------------------------------------------------------------------------
// Aircraft: coverage dots and interference columns
// ---------------------------------------------------------------------------

type Hex = AircraftData["hexes"][number];

export const CELL_NOT_OBSERVED = 0;
export const CELL_OBSERVED = 1;
export const CELL_HOT = 2;

/** One day of aircraft counts turned into what the GPU needs. Built once per day and kept. */
export interface DayLook {
  /** per hex: CELL_NOT_OBSERVED, CELL_OBSERVED or CELL_HOT */
  status: Uint8Array;
  /** per hex: column height in metres */
  elevation: Float32Array;
  /** per hex: r, g, b, a */
  color: Uint8Array;
  getElevation: (d: Hex, ctx: AccessorContext<Hex>) => number;
  getFillColor: (d: Hex, ctx: AccessorContext<Hex>) => Color;
  /** close-range fill: a faint wash instead of a solid tile */
  getTintColor: (d: Hex, ctx: AccessorContext<Hex>) => Color;
  /** cell outline, drawn when the cells are flat */
  getLineColor: (d: Hex, ctx: AccessorContext<Hex>) => Color;
  getGlowColor: (d: Hex, ctx: AccessorContext<Hex>) => Color;
  /** glow diameter in metres; 0 for cells that are not hot, so they cost no drawing at all */
  getGlowSize: (d: Hex, ctx: AccessorContext<Hex>) => number;
}

/** The day whose columns are drawn: the cursor's day in replay, the newest day in live mode. -1 if there are no days. */
export function sceneDay(a: AircraftData, mode: "replay" | "live", dayIndex: number): number {
  const last = a.days.length - 1;
  if (last < 0) return -1;
  if (mode === "live" || !Number.isFinite(dayIndex)) return last;
  return clamp(Math.trunc(dayIndex), 0, last);
}

function columnHeight(share: number): number {
  const t = clamp((share - RULE.HOT_SHARE) / (COLUMN_FULL_SHARE - RULE.HOT_SHARE), 0, 1);
  return COLUMN_M_AT_THRESHOLD + (COLUMN_M_AT_FULL - COLUMN_M_AT_THRESHOLD) * t ** COLUMN_HEIGHT_EXPONENT;
}

const lookCache = new WeakMap<AircraftData, Map<number, DayLook>>();

export function dayLook(a: AircraftData, day: number): DayLook {
  let perData = lookCache.get(a);
  if (!perData) {
    perData = new Map();
    lookCache.set(a, perData);
  }
  const cached = perData.get(day);
  if (cached) return cached;

  const n = a.hexes.length;
  const status = new Uint8Array(n);
  const elevation = new Float32Array(n);
  const color = new Uint8Array(n * 4);
  /** per hex: alpha of the close-range fill, and r, g, b, a of the outline */
  const tintAlpha = new Uint8Array(n);
  const line = new Uint8Array(n * 4);
  /** per hex: glow strength, 0 for cells that are not hot */
  const glow = new Uint8Array(n);
  const good = a.good[day];
  const bad = a.bad[day];
  if (!Array.isArray(good) || !Array.isArray(bad)) {
    // Reported once per day (the empty result is cached). Nothing is drawn for that day.
    console.error(`aircraft.json has no counts for day index ${day}; no columns are drawn for it`);
  } else {
    for (let i = 0; i < n; i++) {
      const g = good[i];
      const b = bad[i];
      if (!isFiniteNumber(g) || !isFiniteNumber(b) || !isObserved(g, b)) continue;
      const o = i * 4;
      if (isHot(g, b)) {
        const share = b / (g + b);
        const c = shareToRgb(share);
        status[i] = CELL_HOT;
        elevation[i] = columnHeight(share);
        color[o] = c[0];
        color[o + 1] = c[1];
        color[o + 2] = c[2];
        color[o + 3] = HOT_ALPHA;
        tintAlpha[i] = CLOSE_HOT_FILL_ALPHA;
        line[o] = c[0];
        line[o + 1] = c[1];
        line[o + 2] = c[2];
        line[o + 3] = CLOSE_HOT_LINE_ALPHA;
        const g01 = clamp((share - RULE.HOT_SHARE) / (GLOW_FULL_SHARE - RULE.HOT_SHARE), 0, 1);
        glow[i] = Math.round(GLOW_ALPHA_MIN + (GLOW_ALPHA_MAX - GLOW_ALPHA_MIN) * g01);
      } else {
        status[i] = CELL_OBSERVED;
        elevation[i] = SLAB_M;
        color[o] = SLAB_RGBA[0];
        color[o + 1] = SLAB_RGBA[1];
        color[o + 2] = SLAB_RGBA[2];
        color[o + 3] = SLAB_RGBA[3];
        tintAlpha[i] = CLOSE_CALM_FILL_ALPHA;
        line[o] = SLAB_RGBA[0];
        line[o + 1] = SLAB_RGBA[1];
        line[o + 2] = SLAB_RGBA[2];
        line[o + 3] = CLOSE_CALM_LINE_ALPHA;
      }
    }
  }

  const look: DayLook = {
    status,
    elevation,
    color,
    getElevation: (_d, ctx) => elevation[ctx.index],
    getFillColor: (_d, ctx) => {
      const t = ctx.target;
      const o = ctx.index * 4;
      t[0] = color[o];
      t[1] = color[o + 1];
      t[2] = color[o + 2];
      t[3] = color[o + 3];
      return t as unknown as Color;
    },
    getTintColor: (_d, ctx) => {
      const t = ctx.target;
      const o = ctx.index * 4;
      t[0] = color[o];
      t[1] = color[o + 1];
      t[2] = color[o + 2];
      t[3] = tintAlpha[ctx.index];
      return t as unknown as Color;
    },
    getLineColor: (_d, ctx) => {
      const t = ctx.target;
      const o = ctx.index * 4;
      t[0] = line[o];
      t[1] = line[o + 1];
      t[2] = line[o + 2];
      t[3] = line[o + 3];
      return t as unknown as Color;
    },
    getGlowColor: (_d, ctx) => {
      const t = ctx.target;
      t[0] = GLOW_RGB[0];
      t[1] = GLOW_RGB[1];
      t[2] = GLOW_RGB[2];
      t[3] = glow[ctx.index];
      return t as unknown as Color;
    },
    getGlowSize: (_d, ctx) => (glow[ctx.index] > 0 ? GLOW_DIAMETER_M : 0),
  };
  perData.set(day, look);
  return look;
}

const getHexId = (d: Hex): string => d.id;
const getHexPosition = (d: Hex, ctx: AccessorContext<Hex>): Position => {
  const t = ctx.target;
  t[0] = d.lon;
  t[1] = d.lat;
  t[2] = 0;
  return t as unknown as Position;
};

// Solar storm zone (replay): on a day whose highest Kp reaches RULE.KP_ACTIVE, the cells inside the
// aurora zone are tinted amber. The zone is the same test the rule uses (config/rule.ts).
const SOLAR_ZONE_FILL_RGBA = rgba(SUN, 58);
const SOLAR_ZONE_LINE_RGBA = rgba(SUN, 150);

/** The cells inside the aurora zone on this day, or none when the day's highest Kp is below RULE.KP_ACTIVE. */
function solarZoneCells(a: AircraftData, sun: SunData, day: number): Hex[] {
  const name = a.days[day];
  const row = sun.daily_max.find((d) => d.day === name);
  if (!row || !isFiniteNumber(row.kp) || row.kp < RULE.KP_ACTIVE) return [];
  const kp = row.kp;
  return a.hexes.filter((h) =>
    RULE.AURORA_ZONE_MODEL === "kp_oval"
      ? geomagneticLatitude(h.lat, h.lon) >= auroraEdgeLatitude(kp)
      : h.lat >= RULE.AURORA_ZONE_MIN_LAT,
  );
}

function solarZoneLayer(cells: Hex[]): Layer {
  return new H3HexagonLayer<Hex>({
    id: LAYER_ID.solarZone,
    data: cells,
    getHexagon: getHexId,
    highPrecision: HEX_HIGH_PRECISION,
    coverage: HEX_COVERAGE,
    extruded: false,
    filled: true,
    stroked: true,
    getFillColor: SOLAR_ZONE_FILL_RGBA,
    getLineColor: SOLAR_ZONE_LINE_RGBA,
    getLineWidth: CELL_LINE_PX,
    lineWidthUnits: "pixels",
    parameters: GROUND,
    pickable: false,
  });
}

// The cells are drawn by one of three layers, each with its own id: standing columns, flat tiles
// (the Flat map switch), and the close-range tint. A layer never changes between 3D and flat while
// it lives: doing that on one layer, with colour transitions running, left cells with the colours
// of other cells after zooming in and out.

/** Far view: standing columns, or flat tiles when the Flat map switch is on. */
function columnsLayer(a: AircraftData, day: number, flat: boolean, heightScale: number): Layer {
  const look = dayLook(a, day);
  return new H3HexagonLayer<Hex>({
    id: flat ? LAYER_ID.columnsFlat : LAYER_ID.columns,
    data: a.hexes,
    getHexagon: getHexId,
    highPrecision: HEX_HIGH_PRECISION,
    coverage: HEX_COVERAGE,
    extruded: !flat,
    filled: true,
    stroked: false,
    // A uniform: changing it moves no data and restarts no transition.
    elevationScale: heightScale,
    getElevation: look.getElevation,
    getFillColor: look.getFillColor,
    updateTriggers: { getElevation: day, getFillColor: day },
    // Flat cells belong to the ground stack. Standing columns are real 3D.
    parameters: flat ? GROUND : SOLID,
    transitions: COLUMN_TRANSITIONS,
    material: COLUMN_MATERIAL,
    pickable: true,
    autoHighlight: true,
    highlightColor: HOVER_HIGHLIGHT,
  });
}

/** Close view: the cells lie flat as a faint tint with an outline, so the ground and the city show through. */
function closeCellsLayer(a: AircraftData, day: number): Layer {
  const look = dayLook(a, day);
  return new H3HexagonLayer<Hex>({
    id: LAYER_ID.columnsClose,
    data: a.hexes,
    getHexagon: getHexId,
    highPrecision: HEX_HIGH_PRECISION,
    coverage: HEX_COVERAGE,
    extruded: false,
    filled: true,
    stroked: true,
    getLineColor: look.getLineColor,
    getLineWidth: CELL_LINE_PX,
    lineWidthUnits: "pixels",
    getFillColor: look.getTintColor,
    updateTriggers: { getFillColor: day, getLineColor: day },
    parameters: GROUND,
    pickable: true,
    autoHighlight: true,
    highlightColor: HOVER_HIGHLIGHT,
  });
}

let glowSprite: string | null = null;

/** A white disc that fades to nothing at the rim, drawn once and handed to deck.gl as an image. */
function glowSpriteUrl(): string | null {
  if (glowSprite !== null) return glowSprite;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = GLOW_SPRITE_PX;
  canvas.height = GLOW_SPRITE_PX;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const r = GLOW_SPRITE_PX / 2;
  const gradient = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [stop, alpha] of GLOW_FALLOFF) gradient.addColorStop(stop, `rgba(255, 255, 255, ${alpha})`);
  g.fillStyle = gradient;
  g.fillRect(0, 0, GLOW_SPRITE_PX, GLOW_SPRITE_PX);
  glowSprite = canvas.toDataURL("image/png");
  return glowSprite;
}

/** Soft light over the hot cells. Cells that are not hot have strength 0 and are not drawn. */
function glowLayer(a: AircraftData, day: number, opacity: number): Layer | null {
  const sprite = glowSpriteUrl();
  if (!sprite || opacity <= 0) return null;
  const look = dayLook(a, day);
  return new IconLayer<Hex>({
    id: LAYER_ID.glow,
    data: a.hexes,
    opacity,
    getPosition: getHexPosition,
    iconAtlas: sprite,
    iconMapping: GLOW_MAPPING,
    getIcon: getGlowIcon,
    getSize: look.getGlowSize,
    sizeUnits: "meters",
    // Lies on the ground, so it tilts with the map.
    billboard: false,
    getColor: look.getGlowColor,
    alphaCutoff: GLOW_ALPHA_CUTOFF,
    updateTriggers: { getColor: day, getSize: day },
    transitions: GLOW_TRANSITIONS,
    parameters: GLOW_PARAMETERS,
  });
}

// ---------------------------------------------------------------------------
// Area circle and drone marker
// ---------------------------------------------------------------------------

type Path3 = [number, number, number][];

function raisedCircle(lat: number, lon: number, radiusKm: number): Path3 {
  return geodesicCircle(lat, lon, radiusKm, CIRCLE_STEPS).map((p) => [p[0], p[1], OVERLAY_Z_M]);
}

function areaLayer(lat: number, lon: number): Layer {
  return new PolygonLayer<Path3>({
    id: LAYER_ID.area,
    parameters: GROUND,
    data: [raisedCircle(lat, lon, RULE.AREA_RADIUS_KM)],
    getPolygon: identity,
    filled: true,
    stroked: true,
    getFillColor: AREA_FILL_RGBA,
    getLineColor: AREA_RGBA,
    getLineWidth: AREA_PX,
    lineWidthUnits: "pixels",
  });
}

const getPointPosition = (p: PointSel): Position => [p.lon, p.lat];

function droneLayer(points: PointSel[]): Layer {
  return new ScatterplotLayer<PointSel>({
    id: LAYER_ID.drone,
    data: points,
    getPosition: getPointPosition,
    getRadius: DRONE_PX,
    radiusUnits: "pixels",
    getFillColor: rgba(MINT, OPAQUE),
    stroked: true,
    getLineColor: rgba(BG, OPAQUE),
    getLineWidth: DRONE_STROKE_PX,
    lineWidthUnits: "pixels",
    billboard: true,
    parameters: ON_TOP,
  });
}

/** Re-created on every frame while a point is set. Only `radiusScale` and `opacity` differ, both plain numbers. */
function pulseLayer(points: PointSel[], phase: number): Layer {
  const p = clamp(phase, 0, 1);
  return new ScatterplotLayer<PointSel>({
    id: LAYER_ID.dronePulse,
    data: points,
    getPosition: getPointPosition,
    getRadius: 1,
    radiusUnits: "pixels",
    radiusScale: PULSE_MIN_PX + (PULSE_MAX_PX - PULSE_MIN_PX) * easeOut(p),
    opacity: PULSE_OPACITY * (1 - p) ** 2,
    filled: false,
    stroked: true,
    getLineColor: rgba(MINT, OPAQUE),
    getLineWidth: PULSE_LINE_PX,
    lineWidthUnits: "pixels",
    // Lies on the ground, so it tilts with the map.
    billboard: false,
    parameters: ON_TOP,
  });
}

// ---------------------------------------------------------------------------
// Official notices
// ---------------------------------------------------------------------------

interface NoticeShape {
  notice: Notice;
  fromMs: number;
  /** null: no end given */
  toMs: number | null;
  ring: Path3;
  labelPosition: [number, number, number];
  labelOffset: [number, number];
}

interface NoticeDrawn {
  shape: NoticeShape;
  /** replay only: the cursor is past the notice's end */
  ended: boolean;
}

interface NoticeSet {
  shapes: NoticeShape[];
  characters: Set<string>;
}

const NOTICE_HIDDEN = 0;
const NOTICE_ACTIVE = 1;
const NOTICE_ENDED = 2;

function buildNoticeSet(notices: NoticesData): NoticeSet {
  const shapes: NoticeShape[] = [];
  const characters = new Set<string>();
  for (const n of notices.notices) {
    if (!isFiniteNumber(n.lat) || !isFiniteNumber(n.lon) || !isFiniteNumber(n.radius_km) || n.radius_km <= 0) continue;
    const fromMs = Date.parse(n.valid_from);
    if (!Number.isFinite(fromMs)) continue;
    const toParsed = n.valid_to ? Date.parse(n.valid_to) : NaN;
    const ring = raisedCircle(n.lat, n.lon, n.radius_km);
    // Labels sit at the northern edge. Notices close together get stacked labels.
    let stack = 0;
    for (const s of shapes) {
      if (haversineKm(s.labelPosition[1], s.labelPosition[0], ring[0][1], ring[0][0]) < NOTICE_LABEL_STACK_KM) stack++;
    }
    shapes.push({
      notice: n,
      fromMs,
      toMs: Number.isFinite(toParsed) ? toParsed : null,
      ring,
      labelPosition: ring[0],
      labelOffset: [0, -NOTICE_LABEL_GAP_PX - stack * NOTICE_LABEL_LINE_PX],
    });
    for (const ch of Array.from(String(n.id))) characters.add(ch);
  }
  return { shapes, characters };
}

/** Replay: shown from the moment it took effect, dimmed once it has ended. Live: shown while valid now. */
function noticeState(s: NoticeShape, mode: "replay" | "live", timeMs: number, nowMs: number): number {
  if (mode === "live") {
    return s.fromMs <= nowMs && (s.toMs === null || nowMs <= s.toMs) ? NOTICE_ACTIVE : NOTICE_HIDDEN;
  }
  if (s.fromMs > timeMs) return NOTICE_HIDDEN;
  return s.toMs !== null && s.toMs < timeMs ? NOTICE_ENDED : NOTICE_ACTIVE;
}

function noticeLayers(drawn: NoticeDrawn[], characters: Set<string>): Layer[] {
  if (drawn.length === 0) return [];
  return [
    new PolygonLayer<NoticeDrawn>({
      id: LAYER_ID.notices,
      parameters: GROUND,
      data: drawn,
      getPolygon: (d) => d.shape.ring,
      filled: true,
      stroked: true,
      getFillColor: (d) => (d.ended ? NOTICE_FILL_ENDED_RGBA : NOTICE_FILL_RGBA),
      getLineColor: (d) => (d.ended ? NOTICE_LINE_ENDED_RGBA : NOTICE_LINE_RGBA),
      getLineWidth: NOTICE_PX,
      lineWidthUnits: "pixels",
    }),
    new TextLayer<NoticeDrawn>({
      id: LAYER_ID.noticeLabels,
      data: drawn,
      getPosition: (d) => d.shape.labelPosition,
      getText: (d) => String(d.shape.notice.id),
      getSize: NOTICE_LABEL_PX,
      getColor: (d) => (d.ended ? NOTICE_LABEL_ENDED_RGBA : NOTICE_LABEL_RGBA),
      getTextAnchor: "middle",
      getAlignmentBaseline: "bottom",
      getPixelOffset: (d) => d.shape.labelOffset,
      fontFamily: LABEL_FONT,
      fontWeight: LABEL_WEIGHT,
      fontSettings: LABEL_FONT_SETTINGS,
      characterSet: characters,
      outlineWidth: LABEL_OUTLINE,
      outlineColor: LABEL_OUTLINE_RGBA,
      parameters: ON_TOP,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Source pins
// ---------------------------------------------------------------------------

export interface Pin {
  source: Source;
  position: LonLat;
  /** hours from the first display day to the moment Keenable first collected the page */
  hours: number;
  color: RGBA;
}

interface PinSet {
  pins: Pin[];
  byUrl: Map<string, Pin>;
}

const REGION_ANCHOR = new Map<string, { lat: number; lon: number }>(
  REGIONS.map((r) => [r.key, { lat: r.lat, lon: r.lon }]),
);

/**
 * One pin per source collected on or after the first display day.
 * Pins of a region are laid out on a sunflower spiral around the region's anchor, in the order
 * Keenable collected them, so they never sit on top of each other and the cluster grows outward as
 * the replay runs. The layout depends only on the file, so a pin is always in the same place.
 */
function buildPinSet(sources: SourcesData, firstDisplayMs: number): PinSet {
  interface Row {
    source: Source;
    t: number;
    group: string;
    lat: number;
    lon: number;
    tie: number;
  }
  const rows: Row[] = [];
  let unreadable = 0;
  for (const s of sources.sources) {
    const t = Date.parse(s.acquired_at);
    if (!Number.isFinite(t)) {
      unreadable++;
      continue;
    }
    if (t < firstDisplayMs) continue;
    const anchor = REGION_ANCHOR.get(s.region);
    const lat = anchor ? anchor.lat : s.lat;
    const lon = anchor ? anchor.lon : s.lon;
    if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) {
      unreadable++;
      continue;
    }
    rows.push({ source: s, t, group: anchor ? s.region : `${lat},${lon}`, lat, lon, tie: hashString(s.url) });
  }
  if (unreadable > 0) {
    console.warn(`${unreadable} sources have no readable collection time or place and are not drawn as pins`);
  }
  rows.sort((x, y) => x.t - y.t || x.tie - y.tie);

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.group, (counts.get(r.group) ?? 0) + 1);
  let fullest = 1;
  for (const c of counts.values()) if (c > fullest) fullest = c;
  const spacingKm = PIN_SPREAD_KM / Math.sqrt(fullest);

  const placed = new Map<string, number>();
  const pins: Pin[] = [];
  const byUrl = new Map<string, Pin>();
  for (const r of rows) {
    const i = placed.get(r.group) ?? 0;
    placed.set(r.group, i + 1);
    const bearing = (i * GOLDEN_ANGLE_DEG + (hashString(r.group) % 360)) % 360;
    const pin: Pin = {
      source: r.source,
      position: destination(r.lat, r.lon, bearing, spacingKm * Math.sqrt(i + 0.5)),
      hours: (r.t - firstDisplayMs) / HOUR_MS,
      color: PIN_RGBA[r.source.kind] ?? PIN_RGBA.other,
    };
    pins.push(pin);
    byUrl.set(r.source.url, pin);
  }
  return { pins, byUrl };
}

const getPinPosition = (p: Pin): Position => p.position;
const getPinColor = (p: Pin): Color => p.color;
const getPinHours = (p: Pin): number => p.hours;

function pinsLayer(pins: Pin[], hoursNow: number, onClick: (info: PickingInfo<Pin>) => boolean): Layer {
  return new ScatterplotLayer<Pin, DataFilterExtensionProps<Pin>>({
    id: LAYER_ID.pins,
    data: pins,
    getPosition: getPinPosition,
    getRadius: PIN_RADIUS_M,
    radiusUnits: "meters",
    radiusMinPixels: PIN_MIN_PX,
    radiusMaxPixels: PIN_MAX_PX,
    getFillColor: getPinColor,
    stroked: true,
    getLineColor: rgba(BG, OPAQUE),
    getLineWidth: PIN_STROKE_PX,
    lineWidthUnits: "pixels",
    billboard: true,
    pickable: true,
    onClick,
    parameters: ON_TOP,
    // The GPU hides pins collected after the cursor. Moving time changes these two ranges only.
    extensions: PIN_EXTENSIONS,
    getFilterValue: getPinHours,
    filterRange: [FILTER_MIN, hoursNow],
    filterSoftRange: [FILTER_SOFT_MIN, hoursNow - PIN_FADE_HOURS],
  });
}

function pinSelectedLayer(pin: Pin | null): Layer | null {
  if (!pin) return null;
  return new ScatterplotLayer<Pin>({
    id: LAYER_ID.pinSelected,
    data: [pin],
    getPosition: getPinPosition,
    getRadius: PIN_SELECTED_PX,
    radiusUnits: "pixels",
    filled: false,
    stroked: true,
    getLineColor: rgba(TEXT, OPAQUE),
    getLineWidth: PIN_SELECTED_LINE_PX,
    lineWidthUnits: "pixels",
    billboard: true,
    parameters: ON_TOP,
  });
}

// ---------------------------------------------------------------------------
// Aurora (live mode)
// ---------------------------------------------------------------------------

/** Reads the reply of GET /api/sun/live. Throws if it has no aurora points array. */
export function parseAurora(raw: unknown): AuroraPoint[] {
  const list = (raw as { ovation?: unknown } | null)?.ovation;
  if (!Array.isArray(list)) throw new Error("the live sun reply has no aurora map points");
  const out: AuroraPoint[] = [];
  for (const p of list as Partial<AuroraPoint>[]) {
    if (!p || !isFiniteNumber(p.lat) || !isFiniteNumber(p.lon) || !isFiniteNumber(p.v)) continue;
    if (p.v >= AURORA_MIN_VALUE) out.push({ lat: p.lat, lon: p.lon, v: p.v });
  }
  return out;
}

function auroraLayer(points: AuroraPoint[]): Layer | null {
  if (points.length === 0) return null;
  const span = AURORA_FULL_VALUE - AURORA_MIN_VALUE;
  return new ScatterplotLayer<AuroraPoint>({
    id: LAYER_ID.aurora,
    parameters: GROUND,
    data: points,
    getPosition: (p) => [p.lon, p.lat],
    getRadius: AURORA_DOT_M,
    radiusUnits: "meters",
    getFillColor: (p) => {
      const t = clamp((p.v - AURORA_MIN_VALUE) / span, 0, 1);
      return [SUN[0], SUN[1], SUN[2], AURORA_ALPHA_MIN + (AURORA_ALPHA_MAX - AURORA_ALPHA_MIN) * t];
    },
    stroked: false,
  });
}

// ---------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------

/**
 * Returns a function that turns a MapScene into the layer list, bottom to top.
 * Call it once per Deck instance: the layers it hands out belong to that instance.
 */
export function createSceneBuilder(handlers: SceneHandlers): (scene: MapScene) => Layer[] {
  const graticule = memo(graticuleLayer);
  const images = imageLayers();
  const cities = cityLayers();

  const land = memo(landLayers);
  const aurora = memo(auroraLayer);
  const columns = memo(columnsLayer);
  const closeCells = memo(closeCellsLayer);
  const solarCells = memo(solarZoneCells);
  const solarZone = memo(solarZoneLayer);
  const glow = memo(glowLayer);
  const satellite = memo(satelliteLayer);
  // Made the first time the camera comes close enough, then kept.
  let ortho: Layer | null = null;
  let buildings: Layer | null = null;
  const stepped = (v: number): number => Math.round(clamp(v, 0, 1) / ZOOM_OPACITY_STEP) * ZOOM_OPACITY_STEP;
  const gate = (on: boolean, zoom: number, at: number): boolean => zoom >= (on ? at - GATE_HYSTERESIS_ZOOM : at);
  let close = false;
  let satelliteOn = false;
  let orthoOn = false;
  let buildingsOn = false;
  const area = memo(areaLayer);
  const pointList = memo((p: PointSel): PointSel[] => [p]);
  const drone = memo(droneLayer);

  const noticeSet = memo(buildNoticeSet);
  let noticeStates = new Uint8Array(0);
  let noticeShapes: NoticeShape[] | null = null;
  let noticeOut: Layer[] = [];

  const onPinClick = (info: PickingInfo<Pin>): boolean => {
    if (info.object) handlers.onSourceClick(info.object.source);
    // Handled: the click must not also move the drone point.
    return true;
  };
  const pinSet = memo(buildPinSet);
  const pins = memo((list: Pin[], hoursNow: number): Layer => pinsLayer(list, hoursNow, onPinClick));
  const pinSelected = memo(pinSelectedLayer);

  return (scene: MapScene): Layer[] => {
    sceneFrame++;
    const out: Layer[] = [];
    const { data, mode, point } = scene;
    const zoom = isFiniteNumber(scene.zoom) ? scene.zoom : 0;
    // Switches with hysteresis: see GATE_HYSTERESIS_ZOOM.
    close = gate(close, zoom, CLOSE_ZOOM);
    satelliteOn = gate(satelliteOn, zoom, SAT_FADE_FROM_ZOOM);
    orthoOn = gate(orthoOn, zoom, ORTHO_MOUNT_ZOOM);
    buildingsOn = gate(buildingsOn, zoom, BUILDINGS_MOUNT_ZOOM);
    const outline = stepped((OUTLINE_HIDE_ZOOM - zoom) / (OUTLINE_HIDE_ZOOM - OUTLINE_FADE_FROM_ZOOM));

    // Bottom to top: vector land (seen only if the images are missing), the satellite images, the
    // coastline, the graticule.
    const landParts = land(scene.land, outline);
    if (landParts.length > 0) out.push(landParts[0]);
    for (const l of images) out.push(l);
    if (satelliteOn) {
      out.push(satellite(stepped((zoom - SAT_FADE_FROM_ZOOM) / (SAT_FADE_TO_ZOOM - SAT_FADE_FROM_ZOOM))));
    }
    if (orthoOn) {
      if (!ortho) ortho = orthoLayer();
      out.push(ortho);
    } else {
      // Left out of this frame, so deck.gl finalises it: make a new one next time.
      ortho = null;
    }
    for (let i = 1; i < landParts.length; i++) out.push(landParts[i]);
    if (outline > 0) out.push(graticule(outline));

    if (mode === "live" && scene.aurora) {
      const l = aurora(scene.aurora);
      if (l) out.push(l);
    }

    if (data) {
      const a = data.aircraft;
      const day = sceneDay(a, mode, scene.dayIndex);
      if (day >= 0 && a.hexes.length > 0) {
        const scale = isFiniteNumber(scene.columnScale) && scene.columnScale >= 0 ? scene.columnScale : 1;
        if (mode === "replay") {
          const zone = solarCells(a, data.sun, day);
          if (zone.length > 0) out.push(solarZone(zone));
        }
        out.push(close ? closeCells(a, day) : columns(a, day, scene.flat, scale));
        const light = glow(a, day, stepped(1 - (zoom - GLOW_FADE_FROM_ZOOM) / (GLOW_FADE_TO_ZOOM - GLOW_FADE_FROM_ZOOM)));
        if (light) out.push(light);
      }
    }

    if (buildingsOn) {
      if (!buildings) buildings = buildingsLayer();
      out.push(buildings);
    } else {
      buildings = null;
    }

    if (point && isFiniteNumber(point.lat) && isFiniteNumber(point.lon)) out.push(area(point.lat, point.lon));

    if (data) {
      // Notices: the layers are rebuilt only when a notice appears, ends or disappears.
      const set = noticeSet(data.notices);
      let changed = set.shapes !== noticeShapes;
      if (changed) {
        noticeShapes = set.shapes;
        noticeStates = new Uint8Array(set.shapes.length);
      }
      for (let i = 0; i < set.shapes.length; i++) {
        const s = noticeState(set.shapes[i], mode, scene.timeMs, scene.nowMs);
        if (s !== noticeStates[i]) {
          noticeStates[i] = s;
          changed = true;
        }
      }
      if (changed) {
        const drawn: NoticeDrawn[] = [];
        for (let i = 0; i < set.shapes.length; i++) {
          if (noticeStates[i] !== NOTICE_HIDDEN) {
            drawn.push({ shape: set.shapes[i], ended: noticeStates[i] === NOTICE_ENDED });
          }
        }
        noticeOut = noticeLayers(drawn, set.characters);
      }
      for (const l of noticeOut) out.push(l);

      // Pins
      const a = data.aircraft;
      const firstDay = a.days[a.display_start];
      const firstDisplayMs = firstDay ? Date.parse(`${firstDay}T00:00:00Z`) : NaN;
      if (SHOW_SOURCE_PINS && Number.isFinite(firstDisplayMs)) {
        const ps = pinSet(data.sources, firstDisplayMs);
        if (ps.pins.length > 0) {
          const hoursNow =
            mode === "live" ? FILTER_MAX : clamp((scene.timeMs - firstDisplayMs) / HOUR_MS, FILTER_MIN, FILTER_MAX);
          out.push(pins(ps.pins, hoursNow));
          const sel = scene.selectedSource ? ps.byUrl.get(scene.selectedSource.url) : undefined;
          const ring = pinSelected(sel && sel.hours <= hoursNow ? sel : null);
          if (ring) out.push(ring);
        }
      }
    }

    if (point && isFiniteNumber(point.lat) && isFiniteNumber(point.lon)) {
      const list = pointList(point);
      out.push(pulseLayer(list, scene.pulse));
      out.push(drone(list));
    }

    for (const l of cities) out.push(l);
    return out;
  };
}

// ---------------------------------------------------------------------------
// For the callout cards
// ---------------------------------------------------------------------------

const noticeSetCache = new WeakMap<NoticesData, NoticeSet>();

/**
 * The newest official notice with a position that is in force at the cursor (replay) or now (live),
 * by the same test that draws the rings. Returns the notice object itself, so the caller can tell a
 * change by identity. Dates are parsed once per file.
 */
export function newestNoticeInForce(
  notices: NoticesData,
  mode: "replay" | "live",
  timeMs: number,
  nowMs: number,
): Notice | null {
  let set = noticeSetCache.get(notices);
  if (!set) {
    set = buildNoticeSet(notices);
    noticeSetCache.set(notices, set);
  }
  let best: NoticeShape | null = null;
  for (const s of set.shapes) {
    if (noticeState(s, mode, timeMs, nowMs) !== NOTICE_ACTIVE) continue;
    if (best === null || s.fromMs > best.fromMs) best = s;
  }
  return best ? best.notice : null;
}
