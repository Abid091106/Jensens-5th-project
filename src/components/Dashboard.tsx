"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { FlyToInterpolator, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { ColumnLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from "@deck.gl/layers";
import Map from "react-map-gl/maplibre";
import type { IntegrityState, RegionState, SourceRef, Verdict } from "@/lib/types";
import { VERDICT_TEXT } from "@/lib/rules";

// No-key basemap (CARTO Dark Matter, © OpenStreetMap contributors, © CARTO).
const MAP_STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

type Level = 1 | 2 | 3;
const THEATRE: MapViewState = { longitude: 21.5, latitude: 62.2, zoom: 4.3, pitch: 45, bearing: -12 };

// Time Machine replay presets: 21–23 Nov 2026 Baltic GNSS interference (UTC).
const REPLAYS = [
  { label: "Live", asOf: null },
  { label: "21 Nov 12:00", asOf: "2026-11-21T12:00:00Z" },
  { label: "21 Nov 20:00", asOf: "2026-11-21T20:00:00Z" },
  { label: "22 Nov 09:00", asOf: "2026-11-22T09:00:00Z" },
  { label: "22 Nov 18:00", asOf: "2026-11-22T18:00:00Z" },
  { label: "23 Nov 12:00", asOf: "2026-11-23T12:00:00Z" },
] as const;

const SEV_HEIGHT = { NONE: 0, LOW: 25000, MODERATE: 70000, SEVERE: 140000 } as const;
const rgb = (v: Verdict) => VERDICT_TEXT[v].color;
const css = (c: [number, number, number], a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const fmt = (n: number | null | undefined, d = 1) => (n === null || n === undefined || Number.isNaN(n) ? "n/a" : n.toFixed(d));

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

/** Place a region's source pins in a small ring around its centre (sources have no coordinates). */
function pinsFor(r: RegionState) {
  const n = r.sources.length;
  return r.sources.map((s, i) => {
    const a = (i / Math.max(n, 1)) * Math.PI * 2;
    const rad = 0.35 + 0.08 * (i % 3);
    return { ...s, region: r.region, position: [r.center.lon + rad * 1.8 * Math.cos(a), r.center.lat + rad * Math.sin(a)] as [number, number] };
  });
}

export default function Dashboard() {
  const [data, setData] = useState<(IntegrityState & { cache_age_s?: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [synthetic, setSynthetic] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>(1);
  const [regionId, setRegionId] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [source, setSource] = useState<(SourceRef & { region: string }) | null>(null);
  const [viewState, setViewState] = useState<MapViewState>(THEATRE);
  const [walletId, setWalletId] = useState<string | null>(null);
  const [credits, setCredits] = useState<number | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const orbit = useRef<number | null>(null);

  // ---------- data ----------
  const load = useCallback(async (opts?: { force?: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (asOf) qs.set("as_of", asOf);
      if (synthetic) qs.set("mode", "synthetic");
      const url = opts?.force && !asOf && !synthetic ? "/api/sweep" : `/api/state?${qs}`;
      const res = await fetch(url, { method: opts?.force && !asOf && !synthetic ? "POST" : "GET" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
    } catch (e) {
      setError(String(e));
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

  // ---------- wallet ----------
  const refreshBalance = useCallback(async (id: string) => {
    const r = await fetch(`/api/v1/wallets/${id}`);
    if (r.ok) setCredits((await r.json()).credits);
    else if (r.status === 404) { setWalletId(null); setCredits(null); }
  }, []);

  useEffect(() => {
    const u = new URL(window.location.href);
    const fromUrl = u.searchParams.get("wallet");
    const id = fromUrl ?? store.get("aurora_wallet");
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
    if (!r.ok) return setToast(w.error ?? "Could not create wallet");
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

  const goTheatre = () => { setLevel(1); setRegionId(null); setSiteId(null); setSource(null); fly(THEATRE); };
  const goRegion = (r: RegionState) => {
    setLevel(2); setRegionId(r.id); setSiteId(null); setSource(null);
    const zoom = r.id === "aland" ? 7.6 : r.id === "lapland" || r.id === "eastern-baltic" ? 6.2 : 6.8;
    fly({ longitude: r.center.lon, latitude: r.center.lat, zoom, pitch: 55, bearing: -20 });
  };
  const goSite = (id: string) => {
    const s = data?.flight_sites.find((f) => f.id === id);
    if (!s) return;
    setLevel(3); setSiteId(id); setRegionId(s.region_id); setSource(null);
    fly({ longitude: s.lon, latitude: s.lat, zoom: 10.5, pitch: 70, bearing: 20 }, 3000);
  };

  // Slow orbit at L3 (stops when the user drags).
  useEffect(() => {
    if (level !== 3) return;
    const start = setTimeout(() => {
      orbit.current = window.setInterval(() => setViewState((v) => ({ ...v, bearing: (v.bearing ?? 0) + 0.15, transitionDuration: 0 })), 40);
    }, 3200);
    return () => { clearTimeout(start); if (orbit.current) clearInterval(orbit.current); orbit.current = null; };
  }, [level, siteId]);

  // ---------- layers ----------
  const regions = data?.regions ?? [];
  const selected = regions.find((r) => r.id === regionId) ?? null;
  const site = data?.flight_sites.find((s) => s.id === siteId) ?? null;
  const pins = useMemo(() => (level >= 2 ? regions.filter((r) => !regionId || r.id === regionId).flatMap(pinsFor) : []), [regions, regionId, level]);

  const layers = useMemo(() => {
    if (!data) return [];
    return [
      // OVATION aurora grid as exact 1°×1° cells, glowing by intensity.
      new SolidPolygonLayer({
        id: "aurora",
        data: data.aurora_grid.filter((d) => d.value >= 2),
        getPolygon: (d: any) => [[d.lon - 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat + 0.5], [d.lon - 0.5, d.lat + 0.5]],
        getFillColor: (d: any) => {
          const t = Math.min(1, d.value / 50);
          return [Math.round(40 + 150 * Math.max(0, t - 0.6) * 2.5), Math.round(220 - 90 * t), Math.round(140 + 100 * t), Math.round(25 + 150 * t)];
        },
        updateTriggers: { getFillColor: [data.generated_at] },
      }),
      new ScatterplotLayer({
        id: "region-rings",
        data: level === 3 ? [] : regions,
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getRadius: 55000,
        stroked: true,
        filled: true,
        getFillColor: (r: RegionState) => [...rgb(r.verdict), 40],
        getLineColor: (r: RegionState) => [...rgb(r.verdict), 220],
        lineWidthMinPixels: 1.5,
        pickable: true,
        onClick: (i: PickingInfo<RegionState>) => i.object && goRegion(i.object),
      }),
      new ColumnLayer({
        id: "interference",
        data: level === 3 ? [] : regions.filter((r) => r.reported_interference !== "NONE"),
        diskResolution: 6,
        radius: level === 2 ? 14000 : 26000,
        elevationScale: level === 2 ? 0.3 : 1,
        extruded: true,
        getPosition: (r: RegionState) => [r.center.lon, r.center.lat],
        getElevation: (r: RegionState) => SEV_HEIGHT[r.reported_interference],
        getFillColor: (r: RegionState) => [...rgb(r.verdict), 210],
        pickable: true,
        onClick: (i: PickingInfo<RegionState>) => i.object && goRegion(i.object),
        transitions: { getElevation: 900 },
        updateTriggers: { getElevation: [data.generated_at, asOf], getFillColor: [data.generated_at, asOf] },
      }),
      new ScatterplotLayer({
        id: "source-pins",
        data: pins,
        getPosition: (p: any) => p.position,
        getRadius: 7000,
        radiusMinPixels: 5,
        getFillColor: [94, 234, 212, 230],
        getLineColor: [5, 8, 15, 255],
        stroked: true,
        lineWidthMinPixels: 1,
        pickable: true,
        onClick: (i: PickingInfo<any>) => i.object && setSource(i.object),
      }),
      new ScatterplotLayer({
        id: "site-radius",
        data: level === 3 && site ? [site] : [],
        getPosition: (s: any) => [s.lon, s.lat],
        getRadius: 3000,
        filled: true,
        stroked: true,
        getFillColor: (s: any) => [...rgb(s.verdict), 30],
        getLineColor: (s: any) => [...rgb(s.verdict), 200],
        lineWidthMinPixels: 2,
      }),
      new ScatterplotLayer({
        id: "flight-sites",
        data: data.flight_sites,
        getPosition: (s: any) => [s.lon, s.lat],
        getRadius: level === 3 ? 400 : 6000,
        radiusMinPixels: 6,
        getFillColor: (s: any) => [...rgb(s.verdict), 255],
        getLineColor: [255, 255, 255, 255],
        stroked: true,
        lineWidthMinPixels: 2,
        pickable: true,
        onClick: (i: PickingInfo<any>) => i.object && goSite(i.object.id),
      }),
      new TextLayer({
        id: "labels",
        data: level === 3 && site ? [{ text: site.name, position: [site.lon, site.lat] }] : regions.map((r) => ({ text: r.region, position: [r.center.lon, r.center.lat] })),
        characterSet: "auto",
        getText: (d: any) => d.text,
        getPosition: (d: any) => d.position,
        getSize: 13,
        getColor: [219, 231, 255, 230],
        getPixelOffset: level === 3 ? [0, -22] : [0, -48],
        background: true,
        getBackgroundColor: [5, 8, 15, 170],
        backgroundPadding: [4, 2],
        fontFamily: "system-ui, sans-serif",
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, regions, pins, level, site, asOf]);

  const sw = data?.space_weather;
  const isSynthetic = data?.data_mode === "SYNTHETIC_DEMO";

  return (
    <div className="app">
      <DeckGL
        viewState={viewState}
        onViewStateChange={(e: any) => {
          if (e.interactionState?.isDragging && orbit.current) { clearInterval(orbit.current); orbit.current = null; }
          setViewState(e.viewState);
        }}
        controller={{ dragRotate: true, touchRotate: true }}
        layers={layers}
        getTooltip={(i: PickingInfo<any>) => {
          const o = i.object;
          if (!o) return null;
          if (o.reported_interference) return { text: `${o.region}\n${VERDICT_TEXT[o.verdict as Verdict].label}\nReported: ${o.reported_interference} · Space wx: ${o.space_weather_risk}`, className: "tooltip" };
          if (o.url) return { text: `${o.title}\n${o.url}`, className: "tooltip" };
          if (o.placeholder) return { text: `${o.name}\n${VERDICT_TEXT[o.verdict as Verdict].label}`, className: "tooltip" };
          return null;
        }}
      >
        <Map mapStyle={MAP_STYLE} reuseMaps attributionControl={false} />
      </DeckGL>

      {isSynthetic && <div className="banner">SYNTHETIC DEMO DATA · NOT REAL</div>}

      {/* Top bar */}
      <div className="panel topbar">
        <div className="brand">AURORA<span>SHIELD</span></div>
        <div className="tag">Multi-scale GNSS M&amp;S · Fennoscandia</div>
        <div className="crumbs">
          <button className={`crumb ${level === 1 ? "on" : ""}`} onClick={goTheatre}>L1 Theatre</button>
          <button className={`crumb ${level === 2 ? "on" : ""}`} onClick={() => goRegion(selected ?? regions[0])} disabled={!regions.length}>L2 Corridor{selected ? `: ${selected.region}` : ""}</button>
          <button className={`crumb ${level === 3 ? "on" : ""}`} onClick={() => goSite(siteId ?? data?.flight_sites[0]?.id ?? "")} disabled={!data}>L3 Flight site</button>
        </div>
        <div className="spacer" />
        <div className="tag">
          {data ? `${data.evidence_source} · ${data.replay.mode === "TIME_MACHINE" ? `as of ${data.replay.as_of}` : `cache ${data.cache_age_s ?? 0}s`}` : "…"}
        </div>
      </div>

      {/* Left: MHD model + controls */}
      <div className="panel left">
        <h2>MHD space-weather model</h2>
        <div className="kv">
          <span className="k">Solar wind v</span><span>{fmt(sw?.solar_wind_kms, 0)} km/s</span>
          <span className="k">Density nₚ</span><span>{fmt(sw?.density_cm3)} cm⁻³</span>
          <span className="k">IMF B_z</span><span>{fmt(sw?.bz_nt)} nT</span>
          <span className="k">IMF |B|</span><span>{fmt(sw?.bt_nt)} nT</span>
          <span className="k">Alfvén speed v_A</span><span>{fmt(sw?.alfven_speed_kms, 0)} km/s</span>
          <span className="k">Newell coupling</span><span>{sw?.newell_coupling != null ? Math.round(sw.newell_coupling).toLocaleString() : "n/a"}</span>
          <span className="k">Kp</span><span>{fmt(sw?.kp)}</span>
        </div>
        <div className="formula">v_A = |B| / √(μ₀ nₚ mₚ) · dΦ/dt = v^4/3 B_T^2/3 sin^8/3(θ_c/2)</div>
        <div className="note">{sw?.source ?? "NOAA SWPC"} · {sw?.risk_proxy_label ?? "σφ risk proxy, not a measurement"}. Analytical MHD relations, not a full numerical MHD solver.</div>

        <h3>Evidence sweep (Keenable)</h3>
        <div className="row">
          <button className="btn" onClick={() => load({ force: true })} disabled={loading || !!asOf || synthetic}>{loading ? "Sweeping…" : "Run live sweep"}</button>
          <label className="row note" style={{ marginTop: 0 }}>
            <input type="checkbox" checked={synthetic} onChange={(e) => setSynthetic(e.target.checked)} /> Synthetic demo data
          </label>
        </div>
        {error && <div className="warn">Error: {error}{!synthetic && " · Retry, or tick Synthetic demo data if venue Wi-Fi is down."}</div>}
        {data?.warnings.map((w, i) => <div key={i} className="warn">⚠ {w}</div>)}

        <h3>Rule</h3>
        <div className="note" style={{ marginTop: 0 }}>
          Reported interference + calm space weather → <b style={{ color: "var(--red)" }}>suspected EW jamming</b>. Interference + active aurora → <b style={{ color: "var(--yellow)" }}>mixed</b>. No reports + active aurora → <b style={{ color: "var(--orange)" }}>natural risk</b>. Otherwise <b style={{ color: "var(--green)" }}>no known issues</b>.
        </div>
      </div>

      {/* Right: verdicts, sources, CREEM */}
      <div className="panel right">
        {level === 1 && (
          <>
            <h2>Regions</h2>
            {regions.map((r) => (
              <button key={r.id} className="region" onClick={() => goRegion(r)}>
                <span className="dot" style={{ background: css(rgb(r.verdict)) }} />
                <span style={{ flex: 1 }}>{r.region}</span>
                {r.data_coverage === "LOW" && <span className="badge">low coverage</span>}
                <span className="badge">{r.sources.length} src</span>
              </button>
            ))}
            <h3>Flight sites</h3>
            {data?.flight_sites.map((s) => (
              <button key={s.id} className="region" onClick={() => goSite(s.id)}>
                <span className="dot" style={{ background: css(rgb(s.verdict)) }} />
                <span style={{ flex: 1 }}>{s.name}</span>
              </button>
            ))}
          </>
        )}

        {level >= 2 && selected && (
          <>
            <h2>{level === 3 && site ? site.name : selected.region}</h2>
            <div className="verdict" style={{ borderColor: css(rgb(selected.verdict)), background: css(rgb(selected.verdict), 0.12) }}>
              <div className="big" style={{ color: css(rgb(selected.verdict)) }}>{VERDICT_TEXT[selected.verdict].label}</div>
              <div>{VERDICT_TEXT[selected.verdict].advice}</div>
            </div>
            <div className="kv">
              <span className="k">Reported interference</span><span>{selected.reported_interference}</span>
              <span className="k">σφ risk proxy</span><span>{selected.space_weather_risk}</span>
              <span className="k">OVATION max</span><span>{fmt(selected.aurora_max, 0)}</span>
              <span className="k">Data coverage</span><span>{selected.data_coverage}</span>
            </div>
            {selected.data_coverage === "LOW" && <div className="note">Sparse aircraft data here: absence of reports is not proof of no interference.</div>}

            {source && (
              <>
                <h3>Selected source</h3>
                <div className="src">
                  <div className="t">{source.title}</div>
                  <div className="s">{source.snippet}</div>
                  <div className="m">{source.type} · {source.published_at ?? "date unknown"} · <a href={source.url} target="_blank" rel="noreferrer">open</a></div>
                </div>
              </>
            )}

            <h3>Keenable sources ({selected.sources.length})</h3>
            {selected.sources.length === 0 && <div className="note">No matching reports in this window.</div>}
            {selected.sources.map((s) => (
              <div key={s.url} className="src">
                <div className="t">{s.title}</div>
                <div className="m">{s.type} · {s.published_at ? s.published_at.slice(0, 16).replace("T", " ") : "date unknown"} · <a href={s.url} target="_blank" rel="noreferrer">open</a></div>
              </div>
            ))}
          </>
        )}

        <h3>Access · CREEM credits</h3>
        {walletId ? (
          <div className="kv">
            <span className="k">Wallet</span><span>{walletId.slice(0, 12)}…</span>
            <span className="k">Credits</span><span style={{ color: credits !== null && credits < 100 ? "var(--yellow)" : undefined }}>{credits ?? "…"}</span>
          </div>
        ) : (
          <div className="note" style={{ marginTop: 0 }}>Create a wallet to get an API key and 50 free Pilot credits.</div>
        )}
        <div className="row" style={{ marginTop: 8 }}>
          {!walletId && <button className="btn" onClick={createWallet}>Create wallet</button>}
          <button className={`btn ${level === 3 ? "primary" : ""}`} onClick={() => buy("operator")}>
            {level === 3 ? "Unlock live feed with CREEM · €29" : "Operator pack €29 · 2,000"}
          </button>
          <button className="btn small" onClick={() => buy("starter")}>Top-up €10 · 1,000</button>
        </div>
        <div className="note">1 credit per live query, 5 per historical query. Flat price: storms raise usage, never the price.</div>
      </div>

      {/* Bottom: Time Machine replay */}
      <div className="panel bottom">
        <span className="tag">KEENABLE TIME MACHINE</span>
        <div className="tm">
          {REPLAYS.map((r) => (
            <button key={r.label} className={asOf === r.asOf ? "on" : ""} onClick={() => { setAsOf(r.asOf); }} disabled={loading}>
              {r.label}
            </button>
          ))}
        </div>
        <span className="tag">{asOf ? "Evidence as the web looked then (space weather: current NOAA)" : "Live: refreshes every 2 min"}</span>
      </div>

      <div className="footer">Data: NOAA SWPC · Keenable · Map © OpenStreetMap contributors © CARTO</div>

      {toast && (
        <div className="modal" onClick={() => setToast(null)}>
          <div className="panel"><div>{toast}</div><div className="row" style={{ marginTop: 10 }}><button className="btn">OK</button></div></div>
        </div>
      )}

      {newKey && (
        <div className="modal">
          <div className="panel">
            <h2>Your API key (shown once)</h2>
            <div className="code">{newKey}</div>
            <div className="note">Give this to your agent as AURORA_API_KEY. It is stored only as a hash on the server and won&apos;t be shown again.</div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => { navigator.clipboard?.writeText(newKey).catch(() => {}); }}>Copy</button>
              <button className="btn primary" onClick={() => setNewKey(null)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
