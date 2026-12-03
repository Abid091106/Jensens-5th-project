"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { AmbientLight, DirectionalLight, FlyToInterpolator, LightingEffect, PostProcessEffect, WebMercatorViewport, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { ColumnLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from "@deck.gl/layers";
import { MVTLayer, TerrainLayer } from "@deck.gl/geo-layers";
import { MVTLoader } from "@loaders.gl/mvt";
import { brightnessContrast, hueSaturation } from "@luma.gl/effects";
import Orbit from "./Orbit";
import { _TerrainExtension as TerrainExtension } from "@deck.gl/extensions";
import { TerrainLoader } from "@loaders.gl/terrain";
import Map from "react-map-gl/maplibre";
import type { IntegrityState, RegionState, SourceRef, Verdict } from "@/lib/types";
import { VERDICT_TEXT } from "@/lib/rules";
import { Gauge, Sparkline, Timeline } from "./widgets";

// No-key basemap (CARTO Dark Matter, © OpenStreetMap contributors, © CARTO).
const MAP_STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

// 3D terrain (no keys): AWS Terrain Tiles (Terrarium) + Sentinel-2 cloudless 2016 (CC BY 4.0).
const ELEVATION_TILES = "/api/tiles/elevation/{z}/{x}/{y}"; // proxied: AWS Terrain Tiles (Terrarium)
const IMAGERY_TILES = "/api/tiles/imagery/{z}/{x}/{y}"; // proxied: Sentinel-2 cloudless 2016 (EOX)
const EXAGGERATION = 2.5; // Fennoscandia is low-relief; exaggerate so the Scandes and fells read in 3D
const TERRARIUM = { rScaler: 256 * EXAGGERATION, gScaler: 1 * EXAGGERATION, bScaler: EXAGGERATION / 256, offset: -32768 * EXAGGERATION };
const DRAPE = new TerrainExtension();
const LIGHTING = new LightingEffect({
  ambient: new AmbientLight({ color: [255, 255, 255], intensity: 0.85 }),
  sun: new DirectionalLight({ color: [255, 236, 210], intensity: 1.6, direction: [-1, -2, -1.4] }),
});

// Cinematic colour grade: desaturated, slightly crushed, higher contrast.
const GRADE = [
  new PostProcessEffect(hueSaturation as any, { saturation: -0.32 }),
  new PostProcessEffect(brightnessContrast as any, { brightness: -0.04, contrast: 0.16 }),
];
// 3D buildings: OpenFreeMap vector tiles (OpenMapTiles schema, no key).
const BUILDINGS_TILEJSON = "https://tiles.openfreemap.org/planet";

/** PLACEHOLDER survey route around a flight site (metres east/north of launch). */
const ROUTE_M: [number, number][] = [[0, 0], [650, 420], [1150, -150], [620, -760], [-280, -520], [0, 0]];
function routeFor(lon: number, lat: number, alt = 120): [number, number, number][] {
  const mLat = 1 / 111320, mLon = 1 / (111320 * Math.cos((lat * Math.PI) / 180));
  return ROUTE_M.map(([e, n]) => [lon + e * mLon, lat + n * mLat, alt]);
}
function along(path: [number, number, number][], t: number): [number, number, number] {
  const seg = path.length - 1, f = t * seg, i = Math.min(seg - 1, Math.floor(f)), u = f - i;
  const a = path[i], b = path[i + 1];
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2]];
}
const DECISION: Record<Verdict, { word: string; color: string }> = {
  SUSPECTED_EW_JAMMING: { word: "REROUTE", color: "#ef4444" },
  MIXED: { word: "HOLD", color: "#eab308" },
  NATURAL_RISK: { word: "HOLD · RTK", color: "#f97316" },
  NO_KNOWN_ISSUES: { word: "GO", color: "#22c55e" },
};

type Level = 0 | 1 | 2 | 3;
const THEATRE: MapViewState = { longitude: 21.5, latitude: 61.2, zoom: 4.6, pitch: 58, bearing: -14, maxPitch: 80 } as MapViewState;

// Time Machine replay presets: 21–23 Nov 2026 Baltic GNSS interference (UTC).
const REPLAYS = [
  { label: "LIVE", asOf: null },
  { label: "21 NOV 12:00", asOf: "2026-11-21T12:00:00Z" },
  { label: "21 NOV 20:00", asOf: "2026-11-21T20:00:00Z" },
  { label: "22 NOV 09:00", asOf: "2026-11-22T09:00:00Z" },
  { label: "22 NOV 18:00", asOf: "2026-11-22T18:00:00Z" },
  { label: "23 NOV 12:00", asOf: "2026-11-23T12:00:00Z" },
] as const;

// Callout card offsets (px) at L1 so the Baltic cluster doesn't overlap.
const CALLOUT_OFFSET: Record<string, [number, number]> = {
  "stockholm-gotland": [-150, -60],
  aland: [-40, -150],
  "gulf-of-finland": [140, -110],
  "eastern-baltic": [-60, 70],
  lapland: [-150, -50],
};

const SEV_HEIGHT = { NONE: 0, LOW: 25000, MODERATE: 70000, SEVERE: 140000 } as const;
const PULSING: Verdict[] = ["SUSPECTED_EW_JAMMING", "MIXED", "NATURAL_RISK"];
const rgb = (v: Verdict) => VERDICT_TEXT[v].color;
const css = (c: [number, number, number], a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const fmt = (n: number | null | undefined, d = 1) => (n === null || n === undefined || Number.isNaN(n) ? "—" : n.toFixed(d));

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

function pinsFor(r: RegionState) {
  const n = r.sources.length;
  return r.sources.map((s, i) => {
    const a = (i / Math.max(n, 1)) * Math.PI * 2;
    const rad = 0.35 + 0.08 * (i % 3);
    return { ...s, region: r.region, position: [r.center.lon + rad * 1.8 * Math.cos(a), r.center.lat + rad * Math.sin(a)] as [number, number] };
  });
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return now;
}

function useSize() {
  const [size, setSize] = useState({ w: 1440, h: 900 });
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return size;
}

export default function Dashboard() {
  const [data, setData] = useState<(IntegrityState & { cache_age_s?: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [synthetic, setSynthetic] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>(0);
  const [droneT, setDroneT] = useState(0);
  const [regionId, setRegionId] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [source, setSource] = useState<(SourceRef & { region: string }) | null>(null);
  const [viewState, setViewState] = useState<MapViewState>(THEATRE);
  const [walletId, setWalletId] = useState<string | null>(null);
  const [credits, setCredits] = useState<number | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pulse, setPulse] = useState(0);
  const [terrain, setTerrain] = useState(true);
  const terrainErrors = useRef(0);
  const orbit = useRef<number | null>(null);
  const now = useClock();
  const size = useSize();

  // ---------- data ----------
  const load = useCallback(async (opts?: { force?: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (asOf) qs.set("as_of", asOf);
      if (synthetic) qs.set("mode", "synthetic");
      const forced = opts?.force && !asOf && !synthetic;
      const res = await fetch(forced ? "/api/sweep" : `/api/state?${qs}`, { method: forced ? "POST" : "GET" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setLoading(false);
    }
  }, [asOf, synthetic]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (asOf || synthetic) return;
    const t = setInterval(() => load(), 120_000); // matches the 2-minute server cache
    return () => clearInterval(t);
  }, [asOf, synthetic, load]);

  // Pulse animation for alert rings.
  useEffect(() => {
    const t = setInterval(() => { setPulse((p) => (p + 0.025) % 1); setDroneT((d) => (d + 0.0022) % 1); }, 50);
    return () => clearInterval(t);
  }, []);

  // ---------- wallet ----------
  const refreshBalance = useCallback(async (id: string) => {
    const r = await fetch(`/api/v1/wallets/${id}`);
    if (r.ok) setCredits((await r.json()).credits);
    else if (r.status === 404) { setWalletId(null); setCredits(null); }
  }, []);

  useEffect(() => {
    const u = new URL(window.location.href);
    const id = u.searchParams.get("wallet") ?? store.get("aurora_wallet");
    if (id) { setWalletId(id); store.set("aurora_wallet", id); refreshBalance(id); }
    if (u.searchParams.get("checkout") === "success") {
      setToast("Payment received in CREEM test mode. Credits arrive when the webhook lands.");
      window.history.replaceState({}, "", "/");
      if (id) { let n = 0; const t = setInterval(() => { refreshBalance(id); if (++n > 10) clearInterval(t); }, 3000); }
    }
  }, [refreshBalance]);

  useEffect(() => {
    if (!walletId) return;
    const t = setInterval(() => refreshBalance(walletId), 5000);
    return () => clearInterval(t);
  }, [walletId, refreshBalance]);

  async function createWallet() {
    const r = await fetch("/api/v1/wallets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "dashboard" }) });
    const w = await r.json();
    if (!r.ok) { setToast(w.error ?? "Could not create wallet"); return null; }
    setWalletId(w.wallet_id); setCredits(w.credits); store.set("aurora_wallet", w.wallet_id); setNewKey(w.api_key);
    return w.wallet_id as string;
  }

  async function buy(pack: "operator" | "starter") {
    const id = walletId ?? (await createWallet());
    if (!id) return;
    const r = await fetch("/api/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet_id: id, pack }) });
    const d = await r.json();
    if (!r.ok || !d.checkout_url) return setToast(d.error ?? "Checkout unavailable");
    window.location.href = d.checkout_url;
  }

  // ---------- camera ----------
  const fly = useCallback((v: Partial<MapViewState>, ms = 2200) => {
    setViewState((cur) => ({ ...cur, ...v, transitionDuration: ms, transitionInterpolator: new FlyToInterpolator({ speed: 1.4 }) } as MapViewState));
  }, []);
  const zoomBy = (dz: number) => setViewState((v) => ({ ...v, zoom: (v.zoom ?? 4) + dz, transitionDuration: 300 } as MapViewState));

  const goTheatre = () => {
    const fromOrbit = level === 0;
    setLevel(1); setRegionId(null); setSiteId(null); setSource(null);
    if (fromOrbit) {
      setViewState({ longitude: 23, latitude: 56, zoom: 2.4, pitch: 0, bearing: 0, maxPitch: 80 } as MapViewState);
      setTimeout(() => fly(THEATRE, 3200), 60);
    } else fly(THEATRE);
  };
  const goOrbit = () => { setLevel(0); setRegionId(null); setSiteId(null); setSource(null); };
  const goRegion = (r: RegionState) => {
    setLevel(2); setRegionId(r.id); setSiteId(null); setSource(null);
    const zoom = r.id === "aland" ? 7.6 : r.id === "lapland" || r.id === "eastern-baltic" ? 6.2 : 6.8;
    fly({ longitude: r.center.lon, latitude: r.center.lat, zoom, pitch: 58, bearing: -20 });
  };
  const goSite = (id: string) => {
    const s = data?.flight_sites.find((f) => f.id === id);
    if (!s) return;
    setLevel(3); setSiteId(id); setRegionId(s.region_id); setSource(null);
    fly({ longitude: s.lon + 0.004, latitude: s.lat - 0.004, zoom: 14.4, pitch: 66, bearing: 25 }, 3400);
  };

  useEffect(() => {
    if (level !== 3) return;
    const start = setTimeout(() => {
      orbit.current = window.setInterval(() => setViewState((v) => ({ ...v, bearing: (v.bearing ?? 0) + 0.06, transitionDuration: 0 })), 40);
    }, 3600);
    return () => { clearTimeout(start); if (orbit.current) clearInterval(orbit.current); orbit.current = null; };
  }, [level, siteId]);

  // ---------- derived ----------
  const regions = data?.regions ?? [];
  const selected = regions.find((r) => r.id === regionId) ?? null;
  const site = data?.flight_sites.find((s) => s.id === siteId) ?? null;
  const focus = selected ?? [...regions].sort((a, b) => PULSING.indexOf(a.verdict) - PULSING.indexOf(b.verdict)).find((r) => r.verdict !== "NO_KNOWN_ISSUES") ?? regions[0] ?? null;
  const pins = useMemo(() => (level === 2 ? regions.filter((r) => !regionId || r.id === regionId).flatMap(pinsFor) : []), [regions, regionId, level]);
  const sw = data?.space_weather;
  const isSynthetic = data?.data_mode === "SYNTHETIC_DEMO";

  const allSources = useMemo(() => {
    const seen = new Set<string>();
    return regions.flatMap((r) => r.sources).filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
  }, [regions]);
  const timeline = useMemo(() => {
    const end = asOf ? Date.parse(asOf) : Date.now();
    const days = asOf ? 3 : 7;
    const n = days * 4; // 6-hour buckets
    const start = end - days * 86400_000;
    const counts = Array(n).fill(0);
    for (const s of allSources) {
      const t = s.published_at ? Date.parse(s.published_at) : NaN;
      if (!Number.isFinite(t) || t < start || t > end) continue;
      counts[Math.min(n - 1, Math.floor(((t - start) / (end - start)) * n))]++;
    }
    return { counts, start, end };
  }, [allSources, asOf]);

  // ---------- layers ----------
  const layers = useMemo(() => {
    if (!data) return [];
    const ringData = level === 3 ? [] : regions;
    const drape = terrain ? { extensions: [DRAPE], terrainDrawMode: "drape" as const } : {};
    const offset = terrain ? { extensions: [DRAPE], terrainDrawMode: "offset" as const } : {};
    return [
      terrain &&
        new TerrainLayer({
          id: "terrain",
          minZoom: 0,
          maxZoom: 13,
          strategy: "no-overlap",
          elevationDecoder: TERRARIUM,
          elevationData: ELEVATION_TILES,
          texture: IMAGERY_TILES,
          meshMaxError: 6,
          // Parse tiles on the main thread: no runtime worker download from a CDN.
          loaders: [TerrainLoader],
          loadOptions: { terrain: { worker: false }, worker: false },
          operation: "terrain+draw",
          color: [40, 44, 52],
          material: { ambient: 0.45, diffuse: 0.55, shininess: 8, specularColor: [40, 40, 40] },
          onTileError: (err: unknown) => {
            terrainErrors.current += 1;
            if (terrainErrors.current <= 2) console.warn("[terrain] tile error:", err);
            if (terrainErrors.current > 12) {
              setTerrain(false);
              setToast("3D terrain tiles couldn't load on this network, so the map switched to the flat view.");
            }
          },
        }),
      new SolidPolygonLayer({
        id: "aurora",
        data: data.aurora_grid.filter((d) => d.value >= 2),
        getPolygon: (d: any) => [[d.lon - 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat + 0.5], [d.lon - 0.5, d.lat + 0.5]],
        getFillColor: (d: any) => {
          const t = Math.min(1, d.value / 50);
          const a = terrain ? Math.round(45 + 170 * t) : Math.round(20 + 130 * t); // brighter over satellite imagery
          return [Math.round(30 + 160 * Math.max(0, t - 0.6) * 2.5), Math.round(230 - 60 * t), Math.round(160 + 80 * t), a];
        },
        updateTriggers: { getFillColor: [data.generated_at, terrain] },
        ...drape,
      }),
      new ScatterplotLayer({
        id: "region-rings",
        data: ringData,
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getRadius: 52000,
        stroked: true,
        filled: true,
        getFillColor: (r: RegionState) => [...rgb(r.verdict), 28],
        getLineColor: (r: RegionState) => [...rgb(r.verdict), 230],
        lineWidthMinPixels: 1.5,
        pickable: true,
        onClick: (i: PickingInfo<RegionState>) => i.object && goRegion(i.object),
        ...drape,
      }),
      new ScatterplotLayer({
        id: "region-rings-inner",
        data: ringData,
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getRadius: 30000,
        stroked: true,
        filled: false,
        getLineColor: (r: RegionState) => [...rgb(r.verdict), 120],
        lineWidthMinPixels: 1,
        ...drape,
      }),
      new ScatterplotLayer({
        id: "region-pulse",
        data: ringData.filter((r) => PULSING.includes(r.verdict)),
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getRadius: 52000 * (1 + 0.9 * pulse),
        stroked: true,
        filled: false,
        getLineColor: (r: RegionState) => [...rgb(r.verdict), Math.round(200 * (1 - pulse))],
        lineWidthMinPixels: 2,
        updateTriggers: { getRadius: pulse, getLineColor: pulse },
        ...drape,
      }),
      new ColumnLayer({
        id: "interference",
        data: level === 3 ? [] : regions.filter((r) => r.reported_interference !== "NONE"),
        diskResolution: 24,
        radius: level === 2 ? 12000 : 20000,
        elevationScale: level === 2 ? 0.3 : 1,
        extruded: true,
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getElevation: (r: RegionState) => SEV_HEIGHT[r.reported_interference],
        getFillColor: (r: RegionState) => [...rgb(r.verdict), 190],
        material: { ambient: 0.6, diffuse: 0.6, shininess: 40 },
        pickable: true,
        onClick: (i: PickingInfo<RegionState>) => i.object && goRegion(i.object),
        transitions: { getElevation: 900 },
        updateTriggers: { getElevation: [data.generated_at, asOf], getFillColor: [data.generated_at, asOf] },
        ...offset,
      }),
      new ScatterplotLayer({
        id: "source-pins",
        data: pins,
        getPosition: (p: any) => p.position,
        getRadius: 6000,
        radiusMinPixels: 5,
        getFillColor: [94, 234, 212, 235],
        getLineColor: [10, 10, 12, 255],
        stroked: true,
        lineWidthMinPixels: 1,
        pickable: true,
        onClick: (i: PickingInfo<any>) => i.object && setSource(i.object),
        ...drape,
      }),
      new ScatterplotLayer({
        id: "site-radius",
        data: level === 3 && site ? [site] : [],
        getPosition: (s: any) => [s.lon, s.lat],
        getRadius: 3000 * (1 + 0.25 * pulse),
        filled: true,
        stroked: true,
        getFillColor: (s: any) => [...rgb(s.verdict), 30],
        getLineColor: (s: any) => [...rgb(s.verdict), 220],
        lineWidthMinPixels: 2,
        updateTriggers: { getRadius: pulse },
        ...drape,
      }),
      new ScatterplotLayer({
        id: "flight-sites",
        data: data.flight_sites,
        getPosition: (s: any) => [s.lon, s.lat],
        getRadius: level === 3 ? 18 : 5000,
        radiusMinPixels: 5,
        getFillColor: [245, 158, 11, 255],
        getLineColor: [255, 255, 255, 255],
        stroked: true,
        lineWidthMinPixels: 1.5,
        pickable: true,
        onClick: (i: PickingInfo<any>) => i.object && goSite(i.object.id),
        ...offset,
      }),
      // 3D city at flight-site level (OpenFreeMap buildings, grey like a city model).
      level === 3 &&
        new MVTLayer({
          id: "buildings",
          data: BUILDINGS_TILEJSON,
          minZoom: 13,
          maxZoom: 14,
          loaders: [MVTLoader],
          loadOptions: { mvt: { layers: ["building"], worker: false }, worker: false },
          binary: false,
          extruded: true,
          filled: true,
          stroked: false,
          getElevation: (f: any) => Math.max(4, Number(f.properties?.render_height ?? 8)),
          getFillColor: (f: any) => {
            const h = Number(f.properties?.render_height ?? 8);
            const g = Math.min(215, 125 + h * 1.5);
            return [g, g + 4, g + 10, 245];
          },
          material: { ambient: 0.55, diffuse: 0.7, shininess: 24 },
          ...offset,
        }),
      ...(level === 3 && site
        ? (() => {
            const path = routeFor(site.lon, site.lat);
            const drone = along(path, droneT);
            const wps = path.slice(1, -1).map((p, i) => ({ position: p, label: `WP${i + 1}` }));
            return [
              new PathLayer({ id: "route-glow", data: [{ path }], getPath: (d: any) => d.path, getColor: [245, 158, 11, 70], getWidth: 14, widthUnits: "pixels", ...offset }),
              new PathLayer({ id: "route", data: [{ path }], getPath: (d: any) => d.path, getColor: [251, 191, 36, 255], getWidth: 2.5, widthUnits: "pixels", getDashArray: [6, 4], ...offset }),
              new ScatterplotLayer({ id: "waypoints", data: wps, getPosition: (d: any) => d.position, getRadius: 7, radiusUnits: "pixels", stroked: true, getFillColor: [12, 12, 14, 230], getLineColor: [251, 191, 36, 255], lineWidthMinPixels: 2, ...offset }),
              new TextLayer({ id: "wp-labels", data: wps, getPosition: (d: any) => d.position, getText: (d: any) => d.label, getSize: 11, getColor: [253, 230, 138, 255], getPixelOffset: [0, -16], fontFamily: "ui-monospace, monospace", fontWeight: 700, background: true, getBackgroundColor: [10, 10, 12, 190], backgroundPadding: [4, 2], ...offset }),
              new ScatterplotLayer({ id: "drone-halo", data: [{ p: drone }], getPosition: (d: any) => d.p, getRadius: 22 + 10 * pulse, radiusUnits: "pixels", filled: false, stroked: true, getLineColor: [94, 234, 212, Math.round(220 * (1 - pulse))], lineWidthMinPixels: 2, updateTriggers: { getRadius: pulse, getLineColor: pulse }, ...offset }),
              new ScatterplotLayer({ id: "drone", data: [{ p: drone }], getPosition: (d: any) => d.p, getRadius: 7, radiusUnits: "pixels", getFillColor: [94, 234, 212, 255], stroked: true, getLineColor: [255, 255, 255, 255], lineWidthMinPixels: 2, updateTriggers: { getPosition: droneT }, ...offset }),
            ];
          })()
        : []),
    ].filter(Boolean);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, regions, pins, level, site, asOf, pulse, terrain, droneT]);

  // ---------- callout cards (HTML overlay, projected from map coordinates) ----------
  const callouts = useMemo(() => {
    if (!data || level === 0) return [];
    const vp = new WebMercatorViewport({ ...viewState, width: size.w, height: size.h });
    const items =
      level === 3 && site
        ? [{ id: site.id, title: site.name, verdict: site.verdict, lines: ["Flight site · placeholder"], lon: site.lon, lat: site.lat, off: [0, -120] as [number, number], region: null as RegionState | null }]
        : (level === 2 && selected ? [selected] : regions).map((r) => ({
            id: r.id,
            title: r.region,
            verdict: r.verdict,
            lines: [`REPORTED ${r.reported_interference}`, `σφ RISK ${r.space_weather_risk}`, `${r.sources.length} SRC${r.data_coverage === "LOW" ? " · LOW COV" : ""}`],
            lon: r.center.lon,
            lat: r.center.lat,
            off: (level === 2 ? [0, -170] : CALLOUT_OFFSET[r.id] ?? [0, -90]) as [number, number],
            region: r,
          }));
    return items
      .map((it) => {
        const [x, y] = vp.project([it.lon, it.lat]);
        return { ...it, x, y };
      })
      .filter((it) => it.x > -50 && it.x < size.w + 50 && it.y > -50 && it.y < size.h + 50);
  }, [data, viewState, size, level, site, selected, regions]);

  const kpGauge = sw?.kp != null ? Math.min(1, sw.kp / 9) : 0;
  const creditFrac = credits != null ? Math.min(1, credits / 2000) : 0;

  return (
    <div className="app">
      <div className={`sky ${terrain ? "on" : ""}`} />
      {level === 0 ? (
        <Orbit data={data} pulse={pulse} />
      ) : (
      <DeckGL
        key={terrain ? "deck-terrain" : "deck-flat"} // remount: deck.gl can't drop TerrainExtension from live layers
        effects={terrain ? [LIGHTING, ...GRADE] : GRADE}
        viewState={viewState}
        onViewStateChange={(e: any) => {
          if (e.interactionState?.isDragging && orbit.current) { clearInterval(orbit.current); orbit.current = null; }
          setViewState(e.viewState);
        }}
        controller={{ dragRotate: true, touchRotate: true, maxPitch: 80 } as any}
        layers={layers}
        getTooltip={(i: PickingInfo<any>) => (i.object?.url ? { text: `${i.object.title}\n${i.object.url}`, className: "tooltip" } : null)}
      >
        {!terrain && <Map mapStyle={MAP_STYLE} reuseMaps attributionControl={false} />}
      </DeckGL>
      )}
      <div className="vignette" />

      {/* Callout cards with leader lines */}
      <svg className="leaders" width={size.w} height={size.h}>
        {callouts.map((c) => (
          <g key={c.id}>
            <line x1={c.x} y1={c.y} x2={c.x + c.off[0]} y2={c.y + c.off[1]} stroke={css(rgb(c.verdict), 0.8)} strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={c.x} cy={c.y} r={3} fill={css(rgb(c.verdict))} />
          </g>
        ))}
      </svg>
      {callouts.map((c) => (
        <button
          key={c.id}
          className="callout"
          style={{ left: c.x + c.off[0], top: c.y + c.off[1], borderColor: css(rgb(c.verdict), 0.55) }}
          onClick={() => (c.region ? goRegion(c.region) : undefined)}
        >
          <div className="callout-h"><span className="dot" style={{ background: css(rgb(c.verdict)), boxShadow: `0 0 8px ${css(rgb(c.verdict))}` }} />{c.title}</div>
          <div className="callout-v" style={{ color: css(rgb(c.verdict)) }}>{VERDICT_TEXT[c.verdict].label.toUpperCase()}</div>
          <div className="callout-chips">{c.lines.map((l) => <span key={l}>{l}</span>)}</div>
        </button>
      ))}

      {isSynthetic && <div className="banner">SYNTHETIC DEMO DATA · NOT REAL</div>}
      {level === 0 && (
        <button className="descend" onClick={goTheatre}>
          <span>DESCEND TO THEATRE</span><b>▾</b>
        </button>
      )}

      {/* Top bar */}
      <div className="glass topbar">
        <div className="brand"><span className="logo" />AURORA<b>SHIELD</b></div>
        <div className="seg">
          <button className={level === 0 ? "on" : ""} onClick={goOrbit}>ORBIT</button>
          <button className={level === 1 ? "on" : ""} onClick={goTheatre}>THEATRE</button>
          <button className={level === 2 ? "on" : ""} onClick={() => focus && goRegion(focus)} disabled={!regions.length}>CORRIDOR</button>
          <button className={level === 3 ? "on" : ""} onClick={() => goSite(siteId ?? data?.flight_sites[0]?.id ?? "")} disabled={!data}>FLIGHT SITE</button>
        </div>
        <div className="crumb-text">{level === 0 ? "Low Earth orbit" : level === 1 ? "Fennoscandia · Baltic" : level === 2 ? selected?.region : site?.name}</div>
        <div className="spacer" />
        <button className={`chip toggle-chip ${terrain ? "on" : ""}`} onClick={() => { terrainErrors.current = 0; setTerrain((t) => !t); }} title="3D terrain + satellite imagery">
          {terrain ? "3D TERRAIN ON" : "FLAT MAP"}
        </button>
        <div className="chip"><span className={`live ${asOf ? "off" : ""}`} />{asOf ? "TIME MACHINE" : "LIVE"}</div>
        <div className="chip mono">{data ? (asOf ? asOf.slice(0, 16).replace("T", " ") + "Z" : `CACHE ${data.cache_age_s ?? 0}s`) : "—"}</div>
        <div className="chip mono">{now.toISOString().slice(11, 19)} UTC</div>
      </div>

      {/* Left column */}
      <div className="col left">
        <div className="glass card">
          <div className="card-h"><span>REGION LIST</span><span className="muted mono">{regions.length}</span></div>
          {regions.map((r) => (
            <button key={r.id} className={`row-item ${r.id === regionId ? "sel" : ""}`} onClick={() => goRegion(r)}>
              <span className="dot" style={{ background: css(rgb(r.verdict)), boxShadow: `0 0 6px ${css(rgb(r.verdict))}` }} />
              <span className="ri-name">{r.region}</span>
              <span className="ri-meta mono">{r.sources.length} src</span>
              <span className="pill" style={{ color: css(rgb(r.verdict)), borderColor: css(rgb(r.verdict), 0.4), background: css(rgb(r.verdict), 0.1) }}>
                {r.verdict === "SUSPECTED_EW_JAMMING" ? "EW" : r.verdict === "NATURAL_RISK" ? "AURORA" : r.verdict === "MIXED" ? "MIXED" : "CLEAR"}
              </span>
            </button>
          ))}
        </div>

        <div className="glass card">
          <div className="card-h"><span>MHD SPACE-WEATHER MODEL</span></div>
          <div className="kv">
            <span>Solar wind v</span><b className="mono">{fmt(sw?.solar_wind_kms, 0)} <i>km/s</i></b>
            <span>Density nₚ</span><b className="mono">{fmt(sw?.density_cm3)} <i>cm⁻³</i></b>
            <span>IMF |B|</span><b className="mono">{fmt(sw?.bt_nt)} <i>nT</i></b>
            <span>Alfvén speed v_A</span><b className="mono">{fmt(sw?.alfven_speed_kms, 0)} <i>km/s</i></b>
            <span>Newell coupling</span><b className="mono">{sw?.newell_coupling != null ? Math.round(sw.newell_coupling).toLocaleString() : "—"}</b>
          </div>
          <div className="fine">v_A = |B|/√(μ₀nₚmₚ) · dΦ/dt = v^4/3·B_T^2/3·sin^8/3(θ_c/2). Analytical MHD relations, not a numerical solver.</div>
        </div>

        <div className="glass card">
          <div className="card-h"><span>LIVE TELEMETRY</span><span className="muted mono">NOAA SWPC</span></div>
          <div className="spark-row"><span>Solar wind</span><Sparkline values={sw?.history.speed ?? []} /><b className="mono">{fmt(sw?.solar_wind_kms, 0)}<i> km/s</i></b></div>
          <div className="spark-row"><span>IMF B_z</span><Sparkline values={sw?.history.bz ?? []} zero /><b className="mono">{fmt(sw?.bz_nt)}<i> nT</i></b></div>
          <div className="spark-row"><span>Kp index</span><Sparkline values={sw?.history.kp ?? []} /><b className="mono">{fmt(sw?.kp)}</b></div>
        </div>
      </div>

      {/* Map controls */}
      <div className="mapctl" style={{ display: level === 0 ? "none" : undefined }}>
        <button onClick={() => zoomBy(0.7)} title="Zoom in">+</button>
        <button onClick={() => zoomBy(-0.7)} title="Zoom out">−</button>
        <button onClick={goTheatre} title="Back to theatre">⌖</button>
        <button onClick={() => load({ force: true })} disabled={loading || !!asOf || synthetic} title="Run live sweep">{loading ? "…" : "↻"}</button>
      </div>

      {/* Right column */}
      <div className="col right">
        <div className="glass card">
          <div className="card-h"><span>GNSS STATUS</span><span className="muted mono trunc">{focus?.region ?? "—"}</span></div>
          <div className="status">
            <Gauge value={kpGauge} label={fmt(sw?.kp)} sub="Kp · STORM" color={kpGauge > 0.66 ? "#ef4444" : kpGauge > 0.44 ? "#f59e0b" : "#5eead4"} />
            <div className="status-kv">
              <span>Reported</span><b>{focus?.reported_interference ?? "—"}</b>
              <span>σφ risk</span><b>{focus?.space_weather_risk ?? "—"}</b>
              <span>Aurora max</span><b className="mono">{fmt(focus?.aurora_max, 0)}</b>
              <span>Sources</span><b className="mono">{focus?.sources.length ?? "—"}</b>
            </div>
          </div>
          {focus && (
            <div className="advice" style={{ borderColor: css(rgb(focus.verdict), 0.5), background: css(rgb(focus.verdict), 0.08) }}>
              <div className="advice-v" style={{ color: css(rgb(focus.verdict)) }}>{VERDICT_TEXT[focus.verdict].label.toUpperCase()}</div>
              {VERDICT_TEXT[focus.verdict].advice}
            </div>
          )}
          {focus?.data_coverage === "LOW" && <div className="fine">Sparse aircraft data here: no reports is not proof of no interference.</div>}
          {level === 3 && site && (
            <div className="decision">
              <div>
                <div className="fine" style={{ marginTop: 0, letterSpacing: "0.12em" }}>FLIGHT DECISION</div>
                <div className="decision-word" style={{ color: DECISION[site.verdict].color, textShadow: `0 0 18px ${DECISION[site.verdict].color}` }}>{DECISION[site.verdict].word}</div>
              </div>
              <div className="decision-kv mono">
                <span>ROUTE</span><b>5 WP · PLACEHOLDER</b>
                <span>DRONE</span><b>{Math.round(droneT * 100)}% · 120 m AGL</b>
              </div>
            </div>
          )}
        </div>

        <div className="glass card grow">
          <div className="card-h"><span>KEENABLE EVIDENCE</span><span className="muted mono">{(selected ?? null) ? selected!.sources.length : allSources.length} SRC</span></div>
          {source && (
            <div className="src sel">
              <div className="t">{source.title}</div>
              <div className="s">{source.snippet}</div>
              <div className="m mono">{source.type} · {source.published_at?.slice(0, 16).replace("T", " ") ?? "date unknown"} · <a href={source.url} target="_blank" rel="noreferrer">OPEN ↗</a></div>
            </div>
          )}
          {(selected ? selected.sources : allSources).slice(0, 8).map((s) => (
            <div key={s.url} className="src">
              <div className="t">{s.title}</div>
              <div className="m mono"><span className="pill tiny">{s.type}</span> {s.published_at ? s.published_at.slice(0, 16).replace("T", " ") : "date unknown"} · <a href={s.url} target="_blank" rel="noreferrer">OPEN ↗</a></div>
            </div>
          ))}
          {data && (selected ? selected.sources : allSources).length === 0 && <div className="fine">No matching reports in this window.</div>}
          {error && <div className="warn">⚠ {error}{!synthetic && " · Retry, or switch to synthetic demo data if Wi-Fi is down."}</div>}
          {data?.warnings.map((w, i) => <div key={i} className="warn">⚠ {w}</div>)}
        </div>

        <div className="glass card">
          <div className="card-h"><span>ACCESS · CREEM CREDITS</span><span className="muted mono">{walletId ? walletId.slice(0, 10) + "…" : "NO WALLET"}</span></div>
          <div className="credit-row">
            <b className="big mono">{credits ?? "—"}</b><span className="muted">credits</span>
            <div className="bar"><div style={{ width: `${creditFrac * 100}%`, background: credits != null && credits < 100 ? "#f59e0b" : "#5eead4" }} /></div>
          </div>
          <div className="btns">
            {!walletId && <button className="btn" onClick={createWallet}>CREATE WALLET</button>}
            <button className="btn primary" onClick={() => buy("operator")}>{level === 3 ? "UNLOCK LIVE FEED · €29" : "OPERATOR · €29 / 2,000"}</button>
            <button className="btn" onClick={() => buy("starter")}>TOP-UP · €10 / 1,000</button>
          </div>
          <div className="fine">1 credit per live query · 5 per historical. Flat price: storms raise usage, never the price.</div>
        </div>
      </div>

      {/* Bottom: interference timeline + Time Machine */}
      <div className="glass bottom">
        <div className="card-h">
          <span>INTERFERENCE REPORT TIMELINE</span>
          <span className="muted mono">{asOf ? "KEENABLE TIME MACHINE · 3 DAYS BEFORE AS_OF" : "KEENABLE SEARCH · LAST 7 DAYS"}</span>
          <div className="spacer" />
          <label className="toggle"><input type="checkbox" checked={synthetic} onChange={(e) => setSynthetic(e.target.checked)} /> SYNTHETIC</label>
        </div>
        <Timeline counts={timeline.counts} start={timeline.start} end={timeline.end} />
        <div className="tm">
          {REPLAYS.map((r) => (
            <button key={r.label} className={asOf === r.asOf ? "on" : ""} onClick={() => setAsOf(r.asOf)} disabled={loading}>{r.label}</button>
          ))}
        </div>
      </div>

      <div className="footer">
        NOAA SWPC · Keenable ·{" "}
        {level === 3 && <>OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · </>}
        {terrain ? (
          <>Terrain Tiles (AWS Open Data / Mapzen) · <a href="https://s2maps.eu" target="_blank" rel="noreferrer">Sentinel-2 cloudless - https://s2maps.eu</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017)</>
        ) : (
          <>© OpenStreetMap contributors © CARTO</>
        )}
      </div>

      {toast && (
        <div className="modal" onClick={() => setToast(null)}>
          <div className="glass card"><div>{toast}</div><div className="btns"><button className="btn">OK</button></div></div>
        </div>
      )}
      {newKey && (
        <div className="modal">
          <div className="glass card">
            <div className="card-h"><span>YOUR API KEY · SHOWN ONCE</span></div>
            <div className="code mono">{newKey}</div>
            <div className="fine">Give this to your agent as AURORA_API_KEY. The server keeps only a hash of it.</div>
            <div className="btns">
              <button className="btn" onClick={() => navigator.clipboard?.writeText(newKey).catch(() => {})}>COPY</button>
              <button className="btn primary" onClick={() => setNewKey(null)}>DONE</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
