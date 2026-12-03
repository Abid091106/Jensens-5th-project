"use client";
// L0 "Orbit": Earth from space (deck.gl GlobeView) with satellite imagery,
// aurora glow and alert markers, auto-rotating towards Fennoscandia.

import { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { COORDINATE_SYSTEM, _GlobeView as GlobeView } from "@deck.gl/core";
import { BitmapLayer, ScatterplotLayer, SolidPolygonLayer } from "@deck.gl/layers";
import { TileLayer } from "@deck.gl/geo-layers";
import type { IntegrityState } from "@/lib/types";
import { VERDICT_TEXT } from "@/lib/rules";

const IMAGERY = "/api/tiles/imagery/{z}/{x}/{y}";
const TARGET = { longitude: 23, latitude: 56 };
const START = { longitude: -40, latitude: 38 };
export const ORBIT_ZOOM = 1.15;
/** On-screen globe radius (px) for a GlobeView zoom level. */
export const globeRadiusPx = (zoom: number) => (512 * 2 ** zoom) / (2 * Math.PI);

export default function Orbit({ data, pulse }: { data: IntegrityState | null; pulse: number }) {
  const [view, setView] = useState({ ...START, zoom: ORBIT_ZOOM });
  const [userMoved, setUserMoved] = useState(false);
  const [limb, setLimb] = useState<{ x: number; y: number; r: number } | null>(null);
  const deckRef = useRef<any>(null);

  /** Measure the globe's on-screen centre and radius from the live viewport (for the atmosphere glow). */
  const measure = () => {
    const vp = deckRef.current?.deck?.getViewports?.()[0];
    if (!vp) return;
    const lat0 = (view.latitude * Math.PI) / 180, lon0 = (view.longitude * Math.PI) / 180;
    const [cx, cy] = vp.project([view.longitude, view.latitude]);
    // Sample points just inside the limb (88° away) in several directions; take the largest distance.
    let r = 0;
    for (const brg of [0, 90, 180, 270]) {
      const d = (88 * Math.PI) / 180, b = (brg * Math.PI) / 180;
      const lat = Math.asin(Math.sin(lat0) * Math.cos(d) + Math.cos(lat0) * Math.sin(d) * Math.cos(b));
      const lon = lon0 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat0), Math.cos(d) - Math.sin(lat0) * Math.sin(lat));
      const [x, y] = vp.project([(lon * 180) / Math.PI, (lat * 180) / Math.PI]);
      r = Math.max(r, Math.hypot(x - cx, y - cy));
    }
    if (!limb || Math.abs(limb.r - r) > 1 || Math.abs(limb.x - cx) > 1 || Math.abs(limb.y - cy) > 1) setLimb({ x: cx, y: cy, r });
  };

  // Slow cinematic rotation towards Finland until the user takes over.
  useEffect(() => {
    if (userMoved) return;
    const t = setInterval(() => {
      setView((v) => {
        const dLon = TARGET.longitude - v.longitude;
        const dLat = TARGET.latitude - v.latitude;
        if (Math.abs(dLon) < 0.05 && Math.abs(dLat) < 0.05) return v;
        return { ...v, longitude: v.longitude + dLon * 0.012, latitude: v.latitude + dLat * 0.012 };
      });
    }, 30);
    return () => clearInterval(t);
  }, [userMoved]);

  const layers = useMemo(() => {
    const regions = data?.regions ?? [];
    return [
      // Ocean sphere: visible even if imagery tiles can't load.
      new SolidPolygonLayer({
        id: "earth",
        data: [[[-180, 90], [0, 90], [180, 90], [180, -90], [0, -90], [-180, -90]]],
        getPolygon: (d: any) => d,
        getFillColor: [10, 18, 32, 255],
      }),
      new TileLayer({
        id: "globe-imagery",
        data: IMAGERY,
        minZoom: 0,
        maxZoom: 5,
        tileSize: 256,
        renderSubLayers: (props: any) => {
          const { west, south, east, north } = props.tile.bbox;
          return new BitmapLayer(props, {
            data: undefined,
            image: props.data,
            bounds: [west, south, east, north],
            _imageCoordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          });
        },
      }),
      new SolidPolygonLayer({
        id: "globe-aurora",
        data: (data?.aurora_grid ?? []).filter((d) => d.value >= 3),
        getPolygon: (d: any) => [[d.lon - 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat - 0.5], [d.lon + 0.5, d.lat + 0.5], [d.lon - 0.5, d.lat + 0.5]],
        getFillColor: (d: any) => [80, 255, 190, Math.round(60 + 150 * Math.min(1, d.value / 50))],
      }),
      new ScatterplotLayer({
        id: "globe-pulse",
        data: regions.filter((r) => r.verdict !== "NO_KNOWN_ISSUES"),
        getPosition: (r: any) => [r.center.lon, r.center.lat],
        getRadius: 90000 * (1 + 1.2 * pulse),
        stroked: true,
        filled: false,
        lineWidthMinPixels: 1.5,
        getLineColor: (r: any) => [...VERDICT_TEXT[r.verdict as keyof typeof VERDICT_TEXT].color, Math.round(220 * (1 - pulse))],
        updateTriggers: { getRadius: pulse, getLineColor: pulse },
      }),
      new ScatterplotLayer({
        id: "globe-markers",
        data: regions,
        getPosition: (r: any) => [r.center.lon, r.center.lat],
        getRadius: 40000,
        radiusMinPixels: 3,
        getFillColor: (r: any) => [...VERDICT_TEXT[r.verdict as keyof typeof VERDICT_TEXT].color, 255],
      }),
    ];
  }, [data, pulse]);

  return (
    <>
      <div className="stars" />
      {limb && <div className="atmosphere" style={{ left: limb.x, top: limb.y, width: limb.r * 2, height: limb.r * 2 }} />}
      <DeckGL
        ref={deckRef}
        onAfterRender={measure}
        views={new GlobeView({ resolution: 5 } as any)}
        viewState={view as any}
        onViewStateChange={(e: any) => {
          if (e.interactionState?.isDragging || e.interactionState?.isZooming) setUserMoved(true);
          setView({ longitude: e.viewState.longitude, latitude: e.viewState.latitude, zoom: Math.min(2.2, Math.max(0.6, e.viewState.zoom)) });
        }}
        controller={true}
        layers={layers}
        parameters={{ cullMode: "back" } as any}
      />
      {limb && <div className="limb-shade" style={{ left: limb.x, top: limb.y, width: limb.r * 2, height: limb.r * 2 }} />}
      <div className="orbit-hud">
        <div className="orbit-title">ORBITAL OVERVIEW</div>
        <div className="orbit-sub mono">
          LAT {view.latitude.toFixed(2)}° · LON {view.longitude.toFixed(2)}° · NOAA OVATION AURORA · {data?.regions.filter((r) => r.verdict === "SUSPECTED_EW_JAMMING").length ?? 0} EW ALERTS
        </div>
      </div>
    </>
  );
}
